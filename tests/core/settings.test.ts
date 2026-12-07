import { DEFAULT_SEND_SCHEDULE, cloneSchedule } from '../../src/shared/sendHours'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb } from '../../src/core/db/db'
import { Repo } from '../../src/core/db/repo'
import { DEFAULT_GROQ_MODEL, SETTING_CLAUDE_MODEL, SETTING_GROQ_MODEL } from '../../src/core/ai/llm'
import { EncryptionUnavailableError, SettingsStore, testKey, type Cipher } from '../../src/core/settings'

const SECRET = 'gsk_SEGREDO_1234567890'

/** Cifra reversível de teste: o texto guardado nunca contém a chave em claro. */
function fakeCipher(available = true): Cipher & { encrypt: ReturnType<typeof vi.fn> } {
  return {
    isAvailable: () => available,
    encrypt: vi.fn((s: string) => Buffer.from([...Buffer.from(s, 'utf8')].map((b) => b ^ 0x5a))),
    decrypt: (b: Buffer) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString('utf8')
  }
}

function allSettingsText(repo: Repo, keys: string[]): string {
  return keys.map((k) => repo.getSetting(k) ?? '').join('\n')
}

describe('SettingsStore', () => {
  let repo: Repo

  beforeEach(() => {
    repo = new Repo(openDb(':memory:'))
  })

  it('padrões', () => {
    const s = new SettingsStore(repo, fakeCipher()).get()
    expect(s).toEqual({
      provider: 'groq',
      transcriber: 'groq',
      dailyCapUsd: 1,
      startWithWindows: false,
      claudeModel: 'claude-opus-5-5',
      groqModel: DEFAULT_GROQ_MODEL,
      theme: 'system',
      keys: { groq: false, claude: false, openai: false, gemini: false, mistral: false },
      // v0.4.0: envio direto ligado, com "digitando…", marcar como lida e citar nos grupos
      directSend: true,
      sendTyping: true,
      sendMarkRead: true,
      sendQuoteInGroups: true,
      // v0.4.1: horário de envio ligado, segunda a sexta, 09:00–18:00
      sendSchedule: DEFAULT_SEND_SCHEDULE,
      // v0.18.0: pausas maiores ligadas (a cada 10–15 envios, 3–6 min) e 30 automáticos por dia
      sendBreaks: { enabled: true, everyMin: 10, everyMax: 15, pauseMinMin: 3, pauseMaxMin: 6 },
      autoFollowupsPerDay: 30
    })
  })

  it('v0.18.0: pausas maiores e limite diário: salva o válido, recusa o inválido sem gravar nada', () => {
    const st = new SettingsStore(repo, fakeCipher())
    const custom = { enabled: false, everyMin: 5, everyMax: 50, pauseMinMin: 1, pauseMaxMin: 30 }
    st.save({ sendBreaks: custom, autoFollowupsPerDay: 12 })
    expect(st.get()).toMatchObject({ sendBreaks: custom, autoFollowupsPerDay: 12 })
    expect(st.sendBreaks()).toEqual(custom)
    expect(st.autoFollowupsPerDay()).toBe(12)
    const bads: unknown[] = [
      { ...custom, everyMin: 4 },
      { ...custom, everyMax: 51 },
      { ...custom, everyMin: 20, everyMax: 10 },
      { ...custom, pauseMinMin: 0 },
      { ...custom, pauseMaxMin: 31 },
      { ...custom, pauseMinMin: 7, pauseMaxMin: 6 },
      { ...custom, everyMin: 10.5 },
      { ...custom, enabled: 'sim' },
      { ...custom, extra: 1 },
      { enabled: true },
      null,
      '10-15'
    ]
    for (const b of bads) {
      expect(() => st.save({ sendBreaks: b as any, theme: 'dark' })).toThrow(/sendBreaks/)
    }
    for (const n of [0, 101, 2.5, -1, NaN, '30']) {
      expect(() => st.save({ autoFollowupsPerDay: n as any, theme: 'dark' })).toThrow(/autoFollowupsPerDay/)
    }
    // nada do pedido inválido foi gravado (nem o tema)
    expect(st.get()).toMatchObject({ sendBreaks: custom, autoFollowupsPerDay: 12, theme: 'system' })
    st.save({ autoFollowupsPerDay: 100 })
    expect(st.autoFollowupsPerDay()).toBe(100)
    st.save({ autoFollowupsPerDay: 1 })
    expect(st.autoFollowupsPerDay()).toBe(1)
    // valor ilegível no banco: volta ao padrão
    repo.setSetting('settings.sendBreaks', '{quebrado')
    repo.setSetting('settings.autoFollowupsPerDay', '500')
    expect(st.get()).toMatchObject({ sendBreaks: { enabled: true, everyMin: 10, everyMax: 15, pauseMinMin: 3, pauseMaxMin: 6 }, autoFollowupsPerDay: 30 })
  })

  it('v0.18.0: pausas e limite vão na cópia de segurança e voltam validados', () => {
    const st = new SettingsStore(repo, fakeCipher())
    st.save({ sendBreaks: { enabled: true, everyMin: 8, everyMax: 9, pauseMinMin: 2, pauseMaxMin: 4 }, autoFollowupsPerDay: 45 })
    const out = st.exportable()
    expect(JSON.parse(out.sendBreaks)).toEqual({ enabled: true, everyMin: 8, everyMax: 9, pauseMinMin: 2, pauseMaxMin: 4 })
    expect(out.autoFollowupsPerDay).toBe('45')
    const other = new SettingsStore(new Repo(openDb(':memory:')), fakeCipher())
    expect(other.restore({ ...out, autoFollowupsPerDay: '999' }, { onlyMissing: false })).toBeGreaterThan(0)
    expect(other.get().sendBreaks).toEqual({ enabled: true, everyMin: 8, everyMax: 9, pauseMinMin: 2, pauseMaxMin: 4 })
    // inválido na cópia: fica o atual
    expect(other.get().autoFollowupsPerDay).toBe(30)
  })

  it('envio direto: liga/desliga cada opção; recusa valor que não é sim/não', () => {
    const st = new SettingsStore(repo, fakeCipher())
    expect(st.sendOptions()).toEqual({ enabled: true, typing: true, markRead: true, quoteInGroups: true, schedule: DEFAULT_SEND_SCHEDULE })
    st.save({ directSend: false, sendMarkRead: false })
    expect(st.sendOptions()).toEqual({ enabled: false, typing: true, markRead: false, quoteInGroups: true, schedule: DEFAULT_SEND_SCHEDULE })
    expect(st.get()).toMatchObject({ directSend: false, sendTyping: true, sendMarkRead: false, sendQuoteInGroups: true })
    expect(() => st.save({ sendTyping: 'sim' as any })).toThrow(/sendTyping/)
    expect(st.get().sendTyping).toBe(true)
  })

  it('horário de envio: salva dias e horários; recusa fim antes do início sem gravar nada; ilegível volta ao padrão', () => {
    const st = new SettingsStore(repo, fakeCipher())
    const custom = cloneSchedule(DEFAULT_SEND_SCHEDULE)
    custom.days[6] = { on: true, start: '10:00', end: '12:30' }
    custom.days[1] = { on: true, start: '08:15', end: '18:00' }
    st.save({ sendSchedule: custom })
    expect(st.get().sendSchedule).toEqual(custom)
    expect(st.sendOptions().schedule).toEqual(custom)
    const bad = cloneSchedule(custom)
    bad.days[2] = { on: true, start: '18:00', end: '09:00' }
    expect(() => st.save({ sendSchedule: bad, theme: 'dark' })).toThrow(/sendSchedule/)
    expect(st.get().sendSchedule).toEqual(custom)
    expect(st.theme()).toBe('system')
    st.save({ sendSchedule: { ...custom, enabled: false } })
    expect(st.get().sendSchedule.enabled).toBe(false)
    repo.setSetting('settings.sendSchedule', '{quebrado')
    expect(st.get().sendSchedule).toEqual(DEFAULT_SEND_SCHEDULE)
  })

  it('tema: Automático por padrão; salva Claro/Escuro; recusa valor desconhecido sem gravar nada', () => {
    const st = new SettingsStore(repo, fakeCipher())
    expect(st.theme()).toBe('system')
    st.save({ theme: 'dark' })
    expect(st.get().theme).toBe('dark')
    expect(repo.getSetting('settings.theme')).toBe('dark')
    expect(() => st.save({ theme: 'roxo' as never, dailyCapUsd: 5 })).toThrow(/theme/)
    expect(st.get()).toMatchObject({ theme: 'dark', dailyCapUsd: 1 })
    repo.setSetting('settings.theme', 'lixo')
    expect(st.theme()).toBe('system')
  })

  it('chaves: guardadas cifradas em base64; get() só devolve booleanos; getKey devolve o texto', () => {
    const st = new SettingsStore(repo, fakeCipher())
    st.save({ groqKey: `  ${SECRET} `, claudeKey: 'sk-ant-OUTRA' })
    const view = st.get()
    expect(view.keys).toEqual({ groq: true, claude: true, openai: false, gemini: false, mistral: false })
    expect(JSON.stringify(view)).not.toContain(SECRET)
    expect(JSON.stringify(view)).not.toContain('sk-ant-OUTRA')
    const raw = allSettingsText(repo, ['key.groq', 'key.claude'])
    expect(raw).not.toContain(SECRET)
    expect(repo.getSetting('key.groq')).toMatch(/^[A-Za-z0-9+/]+=*$/)
    expect(st.getKey('groq')).toBe(SECRET)
    expect(st.getKey('claude')).toBe('sk-ant-OUTRA')
    expect(st.getKey('openai')).toBeNull()
  })

  it('reservas gratuitas (Gemini, Mistral): chaves cifradas, desligadas até salvar, removíveis', () => {
    const st = new SettingsStore(repo, fakeCipher())
    expect(st.get().keys).toMatchObject({ gemini: false, mistral: false })
    st.save({ geminiKey: ' AIza-SEGREDO ', mistralKey: 'mis-SEGREDO' })
    expect(st.get().keys).toMatchObject({ gemini: true, mistral: true })
    expect(allSettingsText(repo, ['key.gemini', 'key.mistral'])).not.toContain('SEGREDO')
    expect(st.getKey('gemini')).toBe('AIza-SEGREDO')
    expect(st.getKey('mistral')).toBe('mis-SEGREDO')
    st.save({ mistralKey: '' })
    expect(st.get().keys.mistral).toBe(false)
    expect(() => st.save({ geminiKey: 1 as unknown as string })).toThrow()
  })

  it('chave vazia apaga a chave', () => {
    const st = new SettingsStore(repo, fakeCipher())
    st.save({ groqKey: SECRET })
    st.save({ groqKey: '' })
    expect(st.get().keys.groq).toBe(false)
    expect(st.getKey('groq')).toBeNull()
  })

  it('criptografia indisponível: erro e nada é gravado (nem as outras configurações do mesmo pedido)', () => {
    const c = fakeCipher(false)
    const st = new SettingsStore(repo, c)
    expect(() => st.save({ groqKey: SECRET, provider: 'claude' })).toThrow(EncryptionUnavailableError)
    expect(c.encrypt).not.toHaveBeenCalled()
    expect(st.get().keys.groq).toBe(false)
    expect(st.get().provider).toBe('groq')
    // sem chave no pedido, salvar as outras configurações funciona
    st.save({ provider: 'claude' })
    expect(st.get().provider).toBe('claude')
  })

  it('configurações simples persistem; modelos usam as chaves lidas pelo llm.ts', () => {
    const st = new SettingsStore(repo, fakeCipher())
    st.save({ provider: 'claude', transcriber: 'openai', dailyCapUsd: 2.5, startWithWindows: true, claudeModel: 'claude-sonnet-5-5', groqModel: 'outro' })
    expect(new SettingsStore(repo, fakeCipher()).get()).toMatchObject({
      provider: 'claude',
      transcriber: 'openai',
      dailyCapUsd: 2.5,
      startWithWindows: true,
      claudeModel: 'claude-sonnet-5-5',
      groqModel: 'outro'
    })
    expect(repo.getSetting(SETTING_CLAUDE_MODEL)).toBe('claude-sonnet-5-5')
    expect(repo.getSetting(SETTING_GROQ_MODEL)).toBe('outro')
  })

  it('valores inválidos são recusados sem gravar nada', () => {
    const st = new SettingsStore(repo, fakeCipher())
    expect(() => st.save({ provider: 'gpt' as any })).toThrow()
    expect(() => st.save({ dailyCapUsd: -1 })).toThrow()
    expect(() => st.save({ dailyCapUsd: Number.NaN, provider: 'claude' })).toThrow()
    expect(st.get().provider).toBe('groq')
    expect(st.get().dailyCapUsd).toBe(1)
  })

  it('chave que não decifra (outro usuário do Windows) conta como ausente', () => {
    const st = new SettingsStore(repo, fakeCipher())
    st.save({ groqKey: SECRET })
    const broken = new SettingsStore(repo, {
      isAvailable: () => true,
      encrypt: () => Buffer.alloc(0),
      decrypt: () => {
        throw new Error('não decifra')
      }
    })
    expect(broken.getKey('groq')).toBeNull()
    expect(broken.get().keys.groq).toBe(false)
  })
})

describe('testKey', () => {
  const ok = (body: unknown = { data: [] }) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

  it('groq: GET /openai/v1/models com Bearer', async () => {
    const f = vi.fn(async (..._a: any[]) => ok())
    expect(await testKey('groq', SECRET, { fetchImpl: f as any })).toBe(true)
    const [url, init] = f.mock.calls[0]
    expect(String(url)).toBe('https://api.groq.com/openai/v1/models')
    expect(init.method ?? 'GET').toBe('GET')
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`)
  })

  it('openai: GET /v1/models', async () => {
    const f = vi.fn(async (..._a: any[]) => ok())
    expect(await testKey('openai', 'sk-x', { fetchImpl: f as any })).toBe(true)
    expect(String(f.mock.calls[0][0])).toBe('https://api.openai.com/v1/models')
  })

  it('401 ou erro de rede → false (sem lançar)', async () => {
    expect(await testKey('groq', 'x', { fetchImpl: (async () => new Response('', { status: 401 })) as any })).toBe(false)
    expect(
      await testKey('openai', 'x', {
        fetchImpl: (async () => {
          throw new Error('offline')
        }) as any
      })
    ).toBe(false)
    expect(await testKey('groq', '   ', { fetchImpl: (async () => ok()) as any })).toBe(false)
  })

  it('claude: models.list({limit:1}) sem novas tentativas', async () => {
    const f = vi.fn(async (..._a: any[]) => ok({ data: [], has_more: false, first_id: null, last_id: null }))
    expect(await testKey('claude', 'sk-ant-x', { fetchImpl: f as any })).toBe(true)
    expect(f).toHaveBeenCalledTimes(1)
    expect(String(f.mock.calls[0][0])).toContain('/v1/models?limit=1')

    const bad = vi.fn(async (..._a: any[]) =>
      new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'x' } }), { status: 401 })
    )
    expect(await testKey('claude', 'sk-ant-x', { fetchImpl: bad as any })).toBe(false)
    expect(bad).toHaveBeenCalledTimes(1)
  })
})

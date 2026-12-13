import { describe, expect, it } from 'vitest'
import { SYNC_TEXT, syncLine, syncTooltip, whenText, type SyncInfo } from '../../src/shared/sync'

const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime()
const NOW = at(13, 15, 0)
const base: SyncInfo = { state: 'live', upToDateAt: null, lastMessageAt: null, refreshAvailableAt: null }

describe('v0.20.0 "Mensagens em dia": textos', () => {
  it('quando: hoje, ontem ou a data', () => {
    expect(whenText(at(13, 9, 5), NOW)).toBe('hoje às 09:05')
    expect(whenText(at(12, 18, 47), NOW)).toBe('ontem às 18:47')
    expect(whenText(at(10, 7, 0), NOW)).toBe('em 10/12 às 07:00')
  })

  it('em dia: a última mensagem; sem conexão: a última atualização', () => {
    expect(syncLine({ ...base, lastMessageAt: at(13, 14, 42) }, NOW)).toEqual({ title: SYNC_TEXT.live, detail: 'Última mensagem hoje às 14:42', tone: 'ok' })
    expect(syncLine(base, NOW).detail).toBe(SYNC_TEXT.liveDetail)
    expect(syncLine({ ...base, state: 'catching_up' }, NOW)).toMatchObject({ title: SYNC_TEXT.catchingUp, tone: 'busy' })
    expect(syncLine({ ...base, state: 'offline', upToDateAt: at(12, 18, 47) }, NOW)).toEqual({
      title: SYNC_TEXT.offline,
      detail: 'Última atualização ontem às 18:47',
      tone: 'warn'
    })
    expect(syncLine({ ...base, state: 'offline' }, NOW).detail).toBe(SYNC_TEXT.never)
  })

  it('a dica diz desde quando está em tempo real', () => {
    expect(syncTooltip({ ...base, upToDateAt: at(13, 8, 0) }, NOW)).toContain('Em tempo real desde hoje às 08:00')
  })
})

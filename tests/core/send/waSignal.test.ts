import { describe, expect, it } from 'vitest'
import { waAckSignal, waSendSignal } from '../../../src/core/send/waSignal'

/** v0.15.0: as formas de erro do Baileys 7.0.0-rc14 que indicam excesso de envios ou restrição (só o código sai). */
describe('sinais do WhatsApp (freio das campanhas automáticas)', () => {
  const boom = (message: string, o: Record<string, unknown> = {}) => Object.assign(new Error(message), o)

  it('erros de envio', () => {
    // assertNodeErrorFree: new Boom(text, { data: code }) → statusCode 500, código em data
    expect(waSendSignal(boom('rate-overlimit', { data: 429, output: { statusCode: 500 } }))).toBe('rate_limit')
    expect(waSendSignal(boom('x', { data: 463, output: { statusCode: 500 } }))).toBe('account_restricted')
    expect(waSendSignal(boom('Your account has been restricted'))).toBe('account_restricted')
    expect(waSendSignal(boom('forbidden', { output: { statusCode: 403 } }))).toBe('forbidden')
    expect(waSendSignal(boom('Connection Failure', { output: { statusCode: 401 } }))).toBe('logged_out')
    expect(waSendSignal(boom('Stream Errored (conflict)', { output: { statusCode: 440 } }))).toBe('replaced')
    // erros comuns não acionam
    expect(waSendSignal(boom('Timed Out', { output: { statusCode: 408 } }))).toBeNull()
    expect(waSendSignal(boom('Connection Closed', { output: { statusCode: 428 } }))).toBeNull()
    expect(waSendSignal(new Error('timeout'))).toBeNull()
    expect(waSendSignal(null)).toBeNull()
  })

  it('recibo de erro de uma mensagem enviada (messageStubParameters)', () => {
    expect(waAckSignal(['463'])).toBe('account_restricted')
    expect(waAckSignal(['463', 'Your account has been restricted'])).toBe('account_restricted')
    expect(waAckSignal(['429'])).toBe('rate_limit')
    expect(waAckSignal(['479'])).toBeNull()
    expect(waAckSignal(undefined)).toBeNull()
  })
})

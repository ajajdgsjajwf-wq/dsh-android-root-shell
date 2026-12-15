/**
 * Client for the user's root daemon.
 *
 * Protocol (one TCP connection per command, the daemon binds 127.0.0.1):
 *   -> "<token>\n[ref <reviewRef>\n]<base64(command)>\n"
 *   <- command stdout/stderr, then "\n__ROOTD_EXIT__<code>\n"
 * The optional ref is a one-time ticket from the review service; the daemon
 * asks that service for review before executing either way.
 *
 * The daemon is started by the user from Termux with `su`; the engine only
 * ever connects to loopback and never stores or prints the token.
 */

import net from 'node:net'

/**
 * Run one command through the root daemon.
 * @param options - daemon port/token, command, optional reviewRef, timeouts and output cap.
 * @returns exit code, merged output, and truncation/timeout/error flags.
 */
export function runRootCommand({ port, token, command, reviewRef, timeoutMs = 300_000, maxBytes = 256 * 1024 }) {
  return new Promise((resolve) => {
    const payload = Buffer.from(command, 'utf8').toString('base64')
    const chunks = []
    let received = 0
    let settled = false
    let truncated = false
    const socket = net.connect({ host: '127.0.0.1', port })
    const hardTimer = setTimeout(() => finish({ timedOut: true }), timeoutMs)

    const finish = (extra) => {
      if (settled) return
      settled = true
      clearTimeout(hardTimer)
      try {
        socket.destroy()
      } catch {}
      const raw = Buffer.concat(chunks).toString('utf8')
      const match = /\n?__ROOTD_EXIT__(-?\d+)\s*$/u.exec(raw)
      const output = (match === null ? raw : raw.slice(0, match.index)).replace(/^\n/u, '')
      resolve({
        exitCode: match === null ? -1 : Number(match[1]),
        output,
        truncated,
        timedOut: false,
        ...extra
      })
    }

    socket.setTimeout(timeoutMs)
    socket.on('connect', () => {
      const refLine = typeof reviewRef === 'string' && reviewRef !== '' ? `ref ${reviewRef}\n` : ''
      socket.write(`${token}\n${refLine}${payload}\n`)
    })
    socket.on('data', (chunk) => {
      received += chunk.length
      if (received > maxBytes) {
        truncated = true
        finish({})
        return
      }
      chunks.push(chunk)
    })
    socket.on('timeout', () => finish({ timedOut: true }))
    socket.on('error', (error) => finish({ error: String(error?.code ?? error?.message ?? error), exitCode: -1 }))
    socket.on('end', () => finish({}))
    socket.on('close', () => finish({}))
  })
}

import { EventEmitter } from 'node:events'
import { describe, expect, test, vi } from 'vitest'
import type { OscBundleInput, OscMessageInput } from '../src/index.js'
import type { OscPortOptions, OscStreamPortOptions } from '../src/transport.js'
import { int32, nextEvent, osc, slip, toArray, untypedOsc } from './helpers.js'

const message: OscMessageInput = { address: '/test/freq', args: [440] }
/** message, as it is received: arguments are read with their types */
const receivedMessage = { address: '/test/freq', args: [{ type: 'f', value: 440 }] }
const encodedMessage = toArray(osc.writeOscPacket(message))

/** An OscPort with a mocked sendRaw, standing in for a real transport */
function mockPort(options?: OscPortOptions) {
	return Object.assign(new osc.OscPort(options), { sendRaw: vi.fn() })
}

function mockStreamPort(options?: OscStreamPortOptions) {
	return Object.assign(new osc.OscStreamPort(options), { sendRaw: vi.fn() })
}

describe('OscPort', () => {
	test('is an EventEmitter, with empty options by default', () => {
		const port = new osc.OscPort()
		expect(port).toBeInstanceOf(EventEmitter)
		expect(port.options).toEqual({})
	})

	test('an OscPort on its own has no transport, so open and sendRaw throw', () => {
		const port = new osc.OscPort()
		expect(() => port.open()).toThrow('open is not implemented by this port')
		expect(() => port.sendRaw(new Uint8Array(0))).toThrow('sendRaw is not implemented by this port')
		expect(() => port.send(message)).toThrow('sendRaw is not implemented by this port')
	})

	test('send encodes the packet and passes it to sendRaw as a Buffer, with any extra arguments', () => {
		const port = mockPort()
		port.send(message, '10.0.0.1', 9000)
		expect(port.sendRaw).toHaveBeenCalledTimes(1)
		const [buf, address, remotePort] = port.sendRaw.mock.calls[0]
		expect(Buffer.isBuffer(buf)).toBe(true)
		expect(toArray(buf)).toEqual(encodedMessage)
		expect(address).toBe('10.0.0.1')
		expect(remotePort).toBe(9000)
	})

	test('send uses the port options when encoding', () => {
		const port = mockPort({ strictTypes: true })
		port.send({ address: '/a', args: [{ type: 'i', value: 1 }] })
		expect(toArray(port.sendRaw.mock.calls[0][0])).toEqual(
			toArray(osc.writeOscPacket({ address: '/a', args: [{ type: 'i', value: 1 }] }, { strictTypes: true }))
		)
	})

	test('encodePacket emits an error, and returns undefined, for an invalid packet', () => {
		const port = mockPort()
		const onError = vi.fn()
		port.on('error', onError)
		expect((port as any).encodePacket({ address: 'nope' })).toBeUndefined()
		expect(onError.mock.calls[0][0].message).toContain('An OSC message must contain a valid address')
	})

	test('a packet with a "buffer" property is not treated specially', () => {
		const port = mockPort()
		const onError = vi.fn()
		port.on('error', onError)
		expect((port as any).encodePacket({ buffer: message } as any)).toBeUndefined()
		expect(onError).toHaveBeenCalledTimes(1)
	})

	test('sending an invalid packet emits an error, and sends nothing', () => {
		const port = mockPort()
		const onError = vi.fn()
		port.on('error', onError)
		port.send({ address: 'nope' })
		expect(onError).toHaveBeenCalledTimes(1)
		expect(port.sendRaw).not.toHaveBeenCalled()
	})

	test('decodes incoming data, emitting raw, osc and message events', async () => {
		const port = new osc.OscPort()
		const raw = nextEvent(port, 'raw')
		const oscEvent = nextEvent(port, 'osc')
		const messageEvent = nextEvent(port, 'message')
		const info = { address: '127.0.0.1', port: 1234 }

		port.emit('data', Buffer.from(encodedMessage), info)

		const [rawData, rawInfo] = await raw
		expect(rawData).toBeInstanceOf(Uint8Array)
		expect(toArray(rawData)).toEqual(encodedMessage)
		expect(rawInfo).toBe(info)
		expect(await oscEvent).toEqual([receivedMessage, info])
		expect(await messageEvent).toEqual([receivedMessage, undefined, info])
	})

	test('decodePacket accepts an ArrayBuffer', () => {
		const port = new osc.OscPort()
		const onMessage = vi.fn()
		port.on('message', onMessage)
		;(port as any).decodePacket(new Uint8Array(encodedMessage).buffer)
		expect(onMessage).toHaveBeenCalledWith(receivedMessage, undefined, undefined)
	})

	test('decoding a malformed packet emits decodeError, with the packet info, and no message or error', () => {
		const port = new osc.OscPort()
		const onMessage = vi.fn()
		const onError = vi.fn()
		const onDecodeError = vi.fn()
		port.on('message', onMessage)
		port.on('error', onError)
		port.on('decodeError', onDecodeError)

		// "\0est/freq" | ",f" | 440
		const malformed = [...encodedMessage]
		malformed[0] = 0
		;(port as any).decodePacket(new Uint8Array(malformed), 'info')

		expect(onMessage).not.toHaveBeenCalled()
		expect(onError).not.toHaveBeenCalled()
		expect(onDecodeError.mock.calls[0][0].message).toContain("packet didn't contain an OSC address or a #bundle string")
		expect(onDecodeError.mock.calls[0][1]).toBe('info')
	})

	test('a malformed packet received without a decodeError (or error) listener does not throw', () => {
		const port = new osc.OscPort()
		expect(() => port.emit('data', new Uint8Array([1, 2, 3, 4]), undefined)).not.toThrow()
	})

	test('an exception thrown by a message listener is emitted as an error', () => {
		const port = new osc.OscPort()
		const err = new Error('listener failed')
		const onError = vi.fn()
		const onDecodeError = vi.fn()
		port.on('message', () => {
			throw err
		})
		port.on('error', onError)
		port.on('decodeError', onDecodeError)
		port.emit('data', new Uint8Array(encodedMessage), undefined)
		expect(onError).toHaveBeenCalledWith(err)
		expect(onDecodeError).not.toHaveBeenCalled()
	})

	test('reads addresses without a leading / with the lenientAddresses option', () => {
		const node = osc.writeOscPacket({ address: 'node', args: ['ch/01/mix/fader 0.75'] }, { lenientAddresses: true })

		const strict = new osc.OscPort()
		const onDecodeError = vi.fn()
		strict.on('decodeError', onDecodeError)
		strict.emit('data', node, undefined)
		expect(onDecodeError).toHaveBeenCalledTimes(1)

		const lenient = new osc.OscPort({ lenientAddresses: true })
		const onMessage = vi.fn()
		lenient.on('message', onMessage)
		lenient.emit('data', node, undefined)
		expect(onMessage.mock.calls[0][0]).toEqual({
			address: 'node',
			args: [{ type: 's', value: 'ch/01/mix/fader 0.75' }],
		})
	})

	test('send passes sendRaw a Buffer over the encoded packet, without copying it', () => {
		const port = mockPort()
		port.send(message)
		const [sent] = port.sendRaw.mock.calls[0]
		expect(Buffer.isBuffer(sent)).toBe(true)
		expect(toArray(sent)).toEqual(encodedMessage)
	})

	test('gh-29: receiving Buffer-based blob messages', () => {
		const port = new osc.OscPort({ strictTypes: true })
		const onMessage = vi.fn()
		port.on('message', onMessage)
		const blob = [0, 0, 0, 3, 0x63, 0x61, 0x74, 0]
		;(port as any).decodePacket(
			osc.writeOscMessage({ address: '/test/blobby', args: [{ type: 'b', value: Buffer.from(blob) }] })
		)

		const [received] = onMessage.mock.calls[0]
		expect(received.address).toBe('/test/blobby')
		expect(received.args[0].type).toBe('b')
		expect(toArray(received.args[0].value)).toEqual(blob)
	})
})

describe('Packet events', () => {
	const bundle: OscBundleInput = {
		timeTag: { raw: [3608492400, 0] },
		packets: [
			{ address: '/one', args: [] },
			{ timeTag: { raw: [3608406000, 0] }, packets: [{ address: '/two', args: [] }] },
		],
	}

	test('a bundle emits bundle events, then a message event for each message, with its bundle time tag', () => {
		const port = new osc.OscPort({ strictTypes: true })
		const events: unknown[][] = []
		port.on('bundle', (b, timeTag, info) => events.push(['bundle', b.timeTag.raw, timeTag?.raw, info]))
		port.on('message', (m, timeTag, info) => events.push(['message', m.address, timeTag?.raw, info]))

		;(port as any).decodePacket(osc.writeOscPacket(bundle, { strictTypes: true }), 'info')

		expect(events).toEqual([
			['bundle', [3608492400, 0], undefined, 'info'],
			['message', '/one', [3608492400, 0], 'info'],
			// A nested bundle is reported with its parent's time tag, and its messages with its own
			['bundle', [3608406000, 0], [3608492400, 0], 'info'],
			['message', '/two', [3608406000, 0], 'info'],
		])
	})

	test('firePacketEvents of a message', () => {
		const port = new osc.OscPort()
		const onMessage = vi.fn()
		port.on('message', onMessage)
		untypedOsc.firePacketEvents(port, { address: '/a' }, 'tt', 'info')
		expect(onMessage).toHaveBeenCalledWith({ address: '/a' }, 'tt', 'info')
	})

	test('emitClosedPortError emits an Error, with a default or custom message', () => {
		const port = new osc.OscPort()
		const onError = vi.fn()
		port.on('error', onError)
		osc.emitClosedPortError(port)
		osc.emitClosedPortError(port, 'custom')
		expect(onError.mock.calls).toEqual([
			[new Error("Can't send packets on a closed port. Please open (or reopen) it by calling open().")],
			[new Error('custom')],
		])
		expect(onError.mock.calls[0][0]).toBeInstanceOf(Error)
	})
})

describe('OscStreamPort', () => {
	test('uses SLIP framing by default', () => {
		const port = new osc.OscStreamPort()
		expect(port).toBeInstanceOf(osc.OscPort)
		expect(port.options).toEqual({ framing: 'slip' })
	})

	test('encodePacket frames the packet with SLIP', () => {
		const port = mockStreamPort()
		const encoded = (port as any).encodePacket(message)
		expect(toArray(encoded)).toEqual(toArray(slip.encode(encodedMessage)))
	})

	test('send passes the SLIP-framed packet to sendRaw', () => {
		const port = mockStreamPort()
		port.send(message)
		expect(toArray(port.sendRaw.mock.calls[0][0])).toEqual(toArray(slip.encode(encodedMessage)))
	})

	test('encodePacket emits an error, and returns undefined, for an invalid packet', () => {
		const port = mockStreamPort()
		const onError = vi.fn()
		port.on('error', onError)
		expect((port as any).encodePacket({ foo: 1 } as any)).toBeUndefined()
		expect(onError).toHaveBeenCalledTimes(1)
	})

	test('decodes SLIP-framed messages split across several chunks', () => {
		const port = new osc.OscStreamPort()
		const onMessage = vi.fn()
		port.on('message', onMessage)

		const framed = toArray(slip.encode(encodedMessage))
		port.emit('data', new Uint8Array(framed.slice(0, 5)), undefined)
		expect(onMessage).not.toHaveBeenCalled()
		port.emit('data', new Uint8Array([...framed.slice(5), ...framed]), undefined)

		expect(onMessage).toHaveBeenCalledTimes(2)
		expect(onMessage.mock.calls[0][0]).toEqual(receivedMessage)
	})

	test('messages decoded from SLIP data have the packet info of the data that completed them', () => {
		const port = new osc.OscStreamPort()
		const onMessage = vi.fn()
		port.on('message', onMessage)
		const framed = toArray(slip.encode(encodedMessage))
		port.emit('data', new Uint8Array(framed.slice(0, 5)), 'first')
		port.emit('data', new Uint8Array(framed.slice(5)), 'second')
		expect(onMessage).toHaveBeenCalledWith(receivedMessage, undefined, 'second')
	})

	test("with framing 'none', decodes each chunk as a packet", () => {
		const port = new osc.OscStreamPort({ framing: 'none' })
		const onMessage = vi.fn()
		port.on('message', onMessage)
		port.emit('data', new Uint8Array(encodedMessage), 'info')
		expect(onMessage).toHaveBeenCalledTimes(1)
		expect(onMessage).toHaveBeenCalledWith(receivedMessage, undefined, 'info')
	})

	test('a SLIP decoder error is emitted as a decodeError, with the packet info', () => {
		const port = new osc.OscStreamPort()
		const decoder = (port as any).decoder as InstanceType<typeof slip.Decoder>
		decoder.maxMessageSize = 4
		decoder.msgBuffer = new Uint8Array(2)
		const onDecodeError = vi.fn()
		port.on('decodeError', onDecodeError)
		port.emit('data', new Uint8Array([slip.END, 1, 2, 3]), 'info')
		expect(onDecodeError).toHaveBeenCalledTimes(1)
		expect(onDecodeError.mock.calls[0][0]).toBeInstanceOf(Error)
		expect(onDecodeError.mock.calls[0][0].message).toContain('The message is too large')
		expect(onDecodeError.mock.calls[0][1]).toBe('info')
	})

	test.each(['slip', 'size-count'] as const)(
		"resetDecoder discards a partly received packet, with framing '%s'",
		(framing) => {
			const port = new osc.OscStreamPort({ framing })
			const onMessage = vi.fn()
			port.on('message', onMessage)
			const first = toArray(osc.writeOscPacket({ address: '/first' }))
			const framed = (bytes: number[]) =>
				framing === 'slip' ? toArray(slip.encode(bytes)) : [...int32(bytes.length), ...bytes]

			// The end of the first packet never arrives
			port.emit('data', new Uint8Array(framed(first).slice(0, 6)), undefined)
			;(port as any).resetDecoder()
			port.emit('data', new Uint8Array(framed(encodedMessage)), undefined)

			expect(onMessage.mock.calls).toEqual([[receivedMessage, undefined, undefined]])
		}
	)

	test("resetDecoder does nothing with framing 'none'", () => {
		expect(() => (new osc.OscStreamPort({ framing: 'none' }) as any).resetDecoder()).not.toThrow()
	})

	test("with framing 'none', sends unframed packets", () => {
		const port = mockStreamPort({ framing: 'none' })
		port.send(message)
		expect(toArray(port.sendRaw.mock.calls[0][0])).toEqual(encodedMessage)
	})

	describe("framing 'size-count'", () => {
		const framed = [...int32(encodedMessage.length), ...encodedMessage]

		test('sends packets prefixed with their size', () => {
			const port = mockStreamPort({ framing: 'size-count' })
			port.send(message)
			expect(toArray(port.sendRaw.mock.calls[0][0])).toEqual(framed)
		})

		test('decodes packets split across, and sharing, chunks, with the packet info of the data that completed them', () => {
			const port = new osc.OscStreamPort({ framing: 'size-count' })
			const onMessage = vi.fn()
			port.on('message', onMessage)

			port.emit('data', new Uint8Array(framed.slice(0, 2)), 'first')
			port.emit('data', new Uint8Array(framed.slice(2, 10)), 'second')
			expect(onMessage).not.toHaveBeenCalled()
			port.emit('data', new Uint8Array([...framed.slice(10), ...framed]), 'third')

			expect(onMessage.mock.calls).toEqual([
				[receivedMessage, undefined, 'third'],
				[receivedMessage, undefined, 'third'],
			])
		})

		test('emits a decodeError for an invalid size', () => {
			const port = new osc.OscStreamPort({ framing: 'size-count' })
			const onDecodeError = vi.fn()
			port.on('decodeError', onDecodeError)
			port.emit('data', new Uint8Array(int32(-1)), undefined)
			expect(onDecodeError.mock.calls[0][0]).toBeInstanceOf(Error)
			expect(onDecodeError.mock.calls[0][0].message).toContain("A packet's size (-1 bytes) is invalid")
		})
	})

	test('throws for an unknown framing', () => {
		expect(() => new osc.OscStreamPort({ framing: 'nope' as any })).toThrow(
			"Unknown framing: nope. It must be 'slip', 'size-count' or 'none'"
		)
	})
})

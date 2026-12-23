import type dgram from 'node:dgram'
import dgramModule from 'node:dgram'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, test, vi, type Mock } from 'vitest'
import type { OscMessageInput, OscUdpPort, OscUdpPortOptions } from '../src/index.js'
import { ipv6Available, nextEvent, osc, toArray } from './helpers.js'

const message: OscMessageInput = { address: '/test/freq', args: [440] }
/** message, as it is received: arguments are read with their types */
const receivedMessage = { address: '/test/freq', args: [{ type: 'i', value: 440 }] }

const openPorts: OscUdpPort[] = []
afterEach(() => {
	for (const port of openPorts.splice(0)) {
		try {
			port.close()
		} catch {
			// already closed
		}
	}
})

/** Opens a UDP port on an ephemeral localhost port, resolving once it is ready */
async function openUDPPort(options: OscUdpPortOptions = {}): Promise<OscUdpPort> {
	const port = new osc.OscUdpPort({ localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', ...options })
	openPorts.push(port)
	const ready = nextEvent(port, 'ready')
	port.open()
	await ready
	return port
}

type FakeSocket = dgram.Socket & {
	send: Mock
	close: Mock
	setBroadcast: Mock
	setMulticastTTL: Mock
	addMembership: Mock
	bind: Mock
}

/** A stand-in for a dgram socket */
function fakeSocket(): FakeSocket {
	return Object.assign(new EventEmitter(), {
		send: vi.fn(),
		close: vi.fn(),
		setBroadcast: vi.fn(),
		setMulticastTTL: vi.fn(),
		addMembership: vi.fn(),
		bind: vi.fn((_port: number, _address: string, callback: () => void) => callback()),
	}) as unknown as FakeSocket
}

describe('OscUdpPort', () => {
	test('binds to any free port on all addresses by default, and has no default remote address or port', () => {
		const port = new osc.OscUdpPort({})
		expect(port).toBeInstanceOf(osc.OscPort)
		expect(port.options).toEqual({ localAddress: '0.0.0.0', localPort: 0 })
		expect(port.socket).toBeUndefined()

		expect(new osc.OscUdpPort({ type: 'udp6' }).options).toEqual({ type: 'udp6', localAddress: '::', localPort: 0 })
	})

	test('sending without an address or port, given or in the options, emits an error', () => {
		const socket = fakeSocket()
		for (const options of [{}, { remoteAddress: '10.0.0.1' }, { remotePort: 9000 }]) {
			const port = new osc.OscUdpPort({ socket, ...options })
			const onError = vi.fn()
			port.on('error', onError)
			port.send(message)
			expect(onError).toHaveBeenCalledWith(
				expect.objectContaining({ message: expect.stringMatching(/^No address or port to send to/) })
			)
		}
		expect(socket.send).not.toHaveBeenCalled()
	})

	test('keeps the given addresses and ports, including port 0', () => {
		const options = { localAddress: '0.0.0.0', localPort: 0, remoteAddress: '10.0.0.1', remotePort: 0 }
		expect(new osc.OscUdpPort({ ...options }).options).toEqual(options)
	})

	test('can be constructed without options, and copies the options it is given', () => {
		expect(new osc.OscUdpPort().options).toEqual({ localAddress: '0.0.0.0', localPort: 0 })

		const options = { localPort: 0 }
		const port = new osc.OscUdpPort(options)
		expect(options).toEqual({ localPort: 0 })
		expect(port.options).not.toBe(options)
	})

	test('sends and receives a message', async () => {
		const receiver = await openUDPPort()
		const sender = await openUDPPort({ remotePort: receiver.socket!.address().port })

		const received = nextEvent(receiver, 'message')
		sender.send(message)
		const [msg, timeTag, info] = await received

		expect(msg).toEqual(receivedMessage)
		expect(timeTag).toBeUndefined()
		expect(info).toMatchObject({ address: '127.0.0.1', port: sender.socket!.address().port, family: 'IPv4' })
	})

	test('sends to an address and port given to send', async () => {
		const receiver = await openUDPPort({ strictTypes: true })
		const sender = await openUDPPort({ remotePort: 1 })

		const received = nextEvent(receiver, 'message')
		sender.send(
			{ address: '/sl/1/down', args: [{ type: 'f', value: 444.4 }] },
			'127.0.0.1',
			receiver.socket!.address().port
		)
		const [msg] = await received

		expect(msg.address).toBe('/sl/1/down')
		expect(msg.args).toHaveLength(1)
		expect(msg.args[0].type).toBe('f')
		expect(msg.args[0].value).toBeCloseTo(444.4, 3)
	})

	test('a port can send to itself', async () => {
		const port = await openUDPPort()
		const received = nextEvent(port, 'message')
		port.sendRaw(osc.writeOscPacket(message), '127.0.0.1', port.socket!.address().port)
		expect((await received)[0]).toEqual(receivedMessage)
	})

	test('emits raw data with the remote info', async () => {
		const receiver = await openUDPPort()
		const sender = await openUDPPort({ remotePort: receiver.socket!.address().port })
		const raw = nextEvent(receiver, 'raw')
		sender.send(message)
		const [data, info] = await raw
		expect(toArray(data)).toEqual(toArray(osc.writeOscPacket(message)))
		expect(info.port).toBe(sender.socket!.address().port)
	})

	test('emits close when the socket closes', async () => {
		const port = await openUDPPort()
		const closed = nextEvent(port, 'close')
		port.close()
		await closed
	})

	test('open does nothing when there is already a socket', async () => {
		const port = await openUDPPort()
		const socket = port.socket
		port.open()
		expect(port.socket).toBe(socket)
	})

	test('emits socket errors, such as failing to bind', async () => {
		const first = await openUDPPort()
		const second = new osc.OscUdpPort({ localAddress: '127.0.0.1', localPort: first.socket!.address().port })
		openPorts.push(second)

		// Binding the same port twice fails unless reuseAddr is set
		const error = nextEvent(second, 'error')
		second.open()
		expect((await error)[0].code).toBe('EADDRINUSE')
	})

	test('after failing to bind, the port can be opened again', async () => {
		const first = await openUDPPort()
		const localPort = first.socket!.address().port
		const second = new osc.OscUdpPort({ localAddress: '127.0.0.1', localPort })
		openPorts.push(second)

		const error = nextEvent(second, 'error')
		second.open()
		await error
		expect(second.socket).toBeUndefined()

		// Sending fails as for a closed port, rather than going nowhere
		const sendError = nextEvent(second, 'error')
		second.send(message)
		expect((await sendError)[0].message).toMatch("Can't send packets on a closed port")

		first.close()
		const ready = nextEvent(second, 'ready')
		second.open()
		await ready
		expect(second.socket!.address().port).toBe(localPort)
	})

	test('errors after binding keep the socket', () => {
		const socket = fakeSocket()
		vi.spyOn(dgramModule, 'createSocket').mockReturnValueOnce(socket)
		const port = new osc.OscUdpPort({})
		port.on('error', () => {})
		port.open()
		socket.emit('error', new Error('later'))
		expect(port.socket).toBe(socket)
		expect(socket.close).not.toHaveBeenCalled()
	})

	test('enables broadcast once bound, when asked', async () => {
		const spy = vi.spyOn((await import('node:dgram')).Socket.prototype, 'setBroadcast')
		try {
			await openUDPPort({ broadcast: true })
			expect(spy).toHaveBeenCalledWith(true)
			spy.mockClear()
			await openUDPPort()
			expect(spy).not.toHaveBeenCalled()
		} finally {
			spy.mockRestore()
		}
	})

	test("emits open, to the application's listeners, before ready", async () => {
		const port = new osc.OscUdpPort({ localAddress: '127.0.0.1', localPort: 0 })
		openPorts.push(port)
		const events: string[] = []
		port.on('open', () => events.push('open'))
		const ready = nextEvent(port, 'ready')
		port.on('ready', () => events.push('ready'))
		port.open()
		await ready
		expect(events).toEqual(['open', 'ready'])
	})

	test('send takes an optional address and port, and is typed so', () => {
		const socket = fakeSocket()
		const port = new osc.OscUdpPort({ socket })
		port.send(message, '10.0.0.2', 9001)
		expect(socket.send.mock.calls[0].slice(3, 5)).toEqual([9001, '10.0.0.2'])

		const typeChecks = () => {
			// @ts-expect-error the address must be a string, and the port a number
			port.send(message, 9001, '10.0.0.2')
			// @ts-expect-error a wrongly typed argument value
			port.send({ address: '/a', args: [{ type: 'f', value: 'abc' }] })
		}
		expect(typeChecks).toBeTypeOf('function')
	})

	test('sending without a socket emits an error', () => {
		const port = new osc.OscUdpPort({})
		const onError = vi.fn()
		port.on('error', onError)
		port.send(message)
		expect(onError.mock.calls[0][0].message).toContain("Can't send packets on a closed port")
	})

	test('close does nothing without a socket', () => {
		expect(() => new osc.OscUdpPort({}).close()).not.toThrow()
	})

	test('after closing, sending emits an error, and the port can be opened again', async () => {
		const port = await openUDPPort()
		const closed = nextEvent(port, 'close')
		port.close()
		expect(port.socket).toBeUndefined()

		const onError = vi.fn()
		port.on('error', onError)
		port.send(message)
		expect(onError.mock.calls[0][0].message).toContain("Can't send packets on a closed port")
		await closed

		const ready = nextEvent(port, 'ready')
		port.open()
		await ready
		const received = nextEvent(port, 'message')
		port.send(message, '127.0.0.1', port.socket!.address().port)
		expect((await received)[0]).toEqual(receivedMessage)
	})

	test('forgets a socket that is closed by something else', async () => {
		const port = await openUDPPort()
		const closed = nextEvent(port, 'close')
		port.socket!.close()
		await closed
		expect(port.socket).toBeUndefined()
	})

	describe('with an existing socket', () => {
		test('listens to the socket immediately, and emits open then ready once constructed', async () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket })
			expect(port.socket).toBe(socket)
			expect(socket.listenerCount('message')).toBe(1)
			expect(socket.listenerCount('close')).toBe(1)

			const events: unknown[][] = []
			port.on('open', (s) => events.push(['open', s]))
			port.on('ready', () => events.push(['ready']))
			await new Promise((resolve) => process.nextTick(resolve))
			expect(events).toEqual([['open', socket], ['ready']])
		})

		test('emits neither open nor ready if closed straight away', async () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket })
			const onEvent = vi.fn()
			port.on('open', onEvent)
			port.on('ready', onEvent)
			port.close()
			await new Promise((resolve) => process.nextTick(resolve))
			expect(onEvent).not.toHaveBeenCalled()
		})

		test('emits data from the socket', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket })
			const onMessage = vi.fn()
			port.on('message', onMessage)
			socket.emit('message', Buffer.from(osc.writeOscPacket(message)), { port: 1 })
			expect(onMessage).toHaveBeenCalledWith(receivedMessage, undefined, { port: 1 })
		})

		test('sendRaw passes the length and defaults the address and port', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket, remoteAddress: '10.0.0.1', remotePort: 9000 })

			port.sendRaw(new Uint8Array(8))
			expect(socket.send).toHaveBeenLastCalledWith(expect.any(Uint8Array), 0, 8, 9000, '10.0.0.1', expect.any(Function))

			port.sendRaw(new Uint8Array(4), '10.0.0.2', 0)
			expect(socket.send).toHaveBeenLastCalledWith(expect.any(Uint8Array), 0, 4, 0, '10.0.0.2', expect.any(Function))
		})

		test('sendRaw uses the length of something without a byteLength', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket })
			port.sendRaw([1, 2, 3], '10.0.0.1', 9000)
			expect(socket.send.mock.calls[0][2]).toBe(3)
		})

		test('sendRaw emits send errors', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)

			port.sendRaw(new Uint8Array(4), '10.0.0.1', 9000)
			const callback = socket.send.mock.calls[0][5]
			callback(null)
			expect(onError).not.toHaveBeenCalled()
			const err = new Error('send failed')
			callback(err)
			expect(onError).toHaveBeenCalledWith(err)
		})

		test('emits the errors of the socket, rather than leaving them unhandled', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)
			const err = new Error('socket failed')
			socket.emit('error', err)
			expect(onError).toHaveBeenCalledWith(err)
			// Still open
			expect(port.socket).toBe(socket)
		})

		test('emits an error for dgram throwing on bad arguments', () => {
			const socket = fakeSocket()
			const err = new RangeError('bad port')
			socket.send.mockImplementation(() => {
				throw err
			})
			const port = new osc.OscUdpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)
			port.sendRaw(new Uint8Array(4), '10.0.0.1', 99999)
			expect(onError).toHaveBeenCalledWith(err)
		})

		describe('sendAsync', () => {
			test('resolves once the packet has been sent', async () => {
				const socket = fakeSocket()
				const port = new osc.OscUdpPort({ socket, remoteAddress: '10.0.0.1', remotePort: 9000 })
				let settled = false
				const sent = port.sendAsync(message).then(() => (settled = true))
				await new Promise((resolve) => setImmediate(resolve))
				expect(settled).toBe(false)
				socket.send.mock.calls[0][5](null)
				await sent
				expect(toArray(socket.send.mock.calls[0][0])).toEqual(toArray(osc.writeOscPacket(message)))
			})

			test('rejects, rather than emitting an error, if sending fails', async () => {
				const socket = fakeSocket()
				const port = new osc.OscUdpPort({ socket })
				const onError = vi.fn()
				port.on('error', onError)

				const sent = port.sendAsync(message, '10.0.0.1', 9000)
				const err = new Error('send failed')
				socket.send.mock.calls[0][5](err)
				await expect(sent).rejects.toBe(err)

				await expect(port.sendAsync({ address: 'bad' })).rejects.toThrow('An OSC message must contain a valid address')
				await expect(port.sendAsync(message)).rejects.toThrow('No address or port to send to')
				port.close()
				await expect(port.sendAsync(message, '10.0.0.1', 9000)).rejects.toThrow("Can't send packets on a closed port")

				expect(onError).not.toHaveBeenCalled()
			})

			test('over a real socket', async () => {
				const receiver = await openUDPPort()
				const sender = await openUDPPort({ remotePort: receiver.socket!.address().port })
				const received = nextEvent(receiver, 'message')
				await sender.sendAsync(message)
				expect((await received)[0]).toEqual(receivedMessage)
			})
		})

		test('close closes the socket', () => {
			const socket = fakeSocket()
			new osc.OscUdpPort({ socket }).close()
			expect(socket.close).toHaveBeenCalledTimes(1)
		})
	})

	describe('multicast', () => {
		/** Opens a port with the options, on a stand-in socket, returning the socket */
		function openOnFakeSocket(options: OscUdpPortOptions): FakeSocket {
			const socket = fakeSocket()
			const spy = vi.spyOn(dgramModule, 'createSocket').mockReturnValue(socket)
			try {
				new osc.OscUdpPort({ localPort: 0, ...options }).open()
			} finally {
				spy.mockRestore()
			}
			return socket
		}

		test('does nothing without multicast options', () => {
			const socket = openOnFakeSocket({})
			expect(socket.setMulticastTTL).not.toHaveBeenCalled()
			expect(socket.addMembership).not.toHaveBeenCalled()
		})

		test('sets the TTL, including 0', () => {
			expect(openOnFakeSocket({ multicastTTL: 0 }).setMulticastTTL).toHaveBeenCalledWith(0)
		})

		test('joins a single group given as a string', () => {
			const options = { multicastMembership: '239.255.255.250' }
			expect(openOnFakeSocket(options).addMembership).toHaveBeenCalledWith('239.255.255.250')
			expect(options.multicastMembership).toBe('239.255.255.250')
		})

		test('joins several groups, optionally on a given interface', () => {
			const socket = openOnFakeSocket({
				multicastMembership: ['239.0.0.1', { address: '239.0.0.2', interface: '10.0.0.5' }],
			})
			expect(socket.addMembership.mock.calls).toEqual([['239.0.0.1'], ['239.0.0.2', '10.0.0.5']])
		})

		test('is set up once the socket is bound', () => {
			const socket = fakeSocket()
			socket.bind.mockImplementation(() => {})
			const spy = vi.spyOn(dgramModule, 'createSocket').mockReturnValue(socket)
			try {
				new osc.OscUdpPort({ localPort: 0, multicastTTL: 2 }).open()
			} finally {
				spy.mockRestore()
			}
			expect(socket.setMulticastTTL).not.toHaveBeenCalled()
			socket.bind.mock.calls[0][2]()
			expect(socket.setMulticastTTL).toHaveBeenCalledWith(2)
		})
	})

	describe('IPv6', () => {
		test.each([
			{ name: 'the default address', options: {}, type: 'udp4' },
			{ name: 'an IPv4 address', options: { localAddress: '0.0.0.0' }, type: 'udp4' },
			{ name: 'the IPv6 any address', options: { localAddress: '::' }, type: 'udp6' },
			{ name: 'an IPv6 address', options: { localAddress: '::1' }, type: 'udp6' },
			{ name: 'an explicit type', options: { localAddress: '0.0.0.0', type: 'udp6' }, type: 'udp6' },
			{ name: 'an explicit type overriding the address', options: { localAddress: '::', type: 'udp4' }, type: 'udp4' },
		] as const)('the socket type for $name is $type', ({ options, type }) => {
			expect((new osc.OscUdpPort({ ...options }) as any).socketType()).toBe(type)
		})

		test('open creates a socket of that type, passing ipv6Only through', () => {
			const socket = fakeSocket()
			const spy = vi.spyOn(dgramModule, 'createSocket').mockReturnValue(socket)
			try {
				const port = new osc.OscUdpPort({ localAddress: '::', localPort: 0, ipv6Only: true })
				const onReady = vi.fn()
				port.on('ready', onReady)
				port.open()
				expect(spy).toHaveBeenCalledWith({ type: 'udp6', ipv6Only: true, reuseAddr: undefined })
				expect(socket.bind).toHaveBeenCalledWith(0, '::', expect.any(Function))
				expect(onReady).toHaveBeenCalled()

				new osc.OscUdpPort({ localPort: 0, reuseAddr: true }).open()
				expect(spy).toHaveBeenLastCalledWith({ type: 'udp4', ipv6Only: undefined, reuseAddr: true })
			} finally {
				spy.mockRestore()
			}
		})

		test('a dual-stack udp6 socket sends to IPv4 addresses as IPv4-mapped addresses', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket, type: 'udp6', remoteAddress: '127.0.0.1', remotePort: 9000 })
			port.sendRaw(new Uint8Array(4), '192.0.2.1', 9000)
			expect(socket.send.mock.calls[0][4]).toBe('::ffff:192.0.2.1')

			// Including the remote address option
			port.sendRaw(new Uint8Array(4))
			expect(socket.send.mock.calls[1][4]).toBe('::ffff:127.0.0.1')
		})

		test('IPv6 addresses and hostnames are sent to as they are', () => {
			const socket = fakeSocket()
			const port = new osc.OscUdpPort({ socket, type: 'udp6' })
			port.sendRaw(new Uint8Array(4), '2001:db8::1', 9000)
			port.sendRaw(new Uint8Array(4), '::ffff:192.0.2.1', 9000)
			port.sendRaw(new Uint8Array(4), 'localhost', 9000)
			expect(socket.send.mock.calls.map((call) => call[4])).toEqual(['2001:db8::1', '::ffff:192.0.2.1', 'localhost'])
		})

		test('IPv4 addresses are not mapped for an IPv6 only socket, or a udp4 socket', () => {
			const ipv6OnlySocket = fakeSocket()
			new osc.OscUdpPort({ socket: ipv6OnlySocket, type: 'udp6', ipv6Only: true }).sendRaw(
				new Uint8Array(4),
				'192.0.2.1',
				9000
			)
			expect(ipv6OnlySocket.send.mock.calls[0][4]).toBe('192.0.2.1')

			const udp4Socket = fakeSocket()
			new osc.OscUdpPort({ socket: udp4Socket }).sendRaw(new Uint8Array(4), '192.0.2.1', 9000)
			expect(udp4Socket.send.mock.calls[0][4]).toBe('192.0.2.1')
		})

		describe.skipIf(!ipv6Available)('over real sockets', () => {
			test('sends and receives a message over IPv6', async () => {
				const receiver = await openUDPPort({ localAddress: '::1' })
				const sender = await openUDPPort({
					localAddress: '::1',
					remoteAddress: '::1',
					remotePort: receiver.socket!.address().port,
				})

				const received = nextEvent(receiver, 'message')
				sender.send(message)
				const [msg, , info] = await received
				expect(msg).toEqual(receivedMessage)
				expect(info).toMatchObject({ address: '::1', family: 'IPv6', port: sender.socket!.address().port })
			})

			test('a dual-stack port receives from, and replies to, IPv4 hosts', async () => {
				const dualStack = await openUDPPort({ localAddress: '::' })
				const ipv4 = await openUDPPort({ remotePort: dualStack.socket!.address().port })

				const atDualStack = nextEvent(dualStack, 'message')
				ipv4.send(message)
				const [, , info] = await atDualStack
				expect(info.address).toBe('::ffff:127.0.0.1')

				const atIPv4 = nextEvent(ipv4, 'message')
				dualStack.send(message, '127.0.0.1', ipv4.socket!.address().port)
				const [msg, , replyInfo] = await atIPv4
				expect(msg).toEqual(receivedMessage)
				expect(replyInfo.family).toBe('IPv4')
			})
		})
	})
})

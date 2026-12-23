import { EventEmitter } from 'node:events'
import net, { type AddressInfo } from 'node:net'
import { afterEach, describe, expect, test, vi, type Mock } from 'vitest'
import type { OscMessage, OscMessageInput, OscTcpPort, OscTcpPortOptions } from '../src/index.js'
import { ipv6Available, nextEvent, osc, slip, toArray } from './helpers.js'

const message: OscMessageInput = { address: '/test/freq', args: [440] }
/** message, as it is received: arguments are read with their types */
const receivedMessage = { address: '/test/freq', args: [{ type: 'i', value: 440 }] }

const cleanup: Array<() => unknown> = []
afterEach(async () => {
	for (const fn of cleanup.splice(0)) await fn()
})

/** Starts a TCP server on an ephemeral port, wrapping each connection in an OscTcpPort */
async function startServer(options: OscTcpPortOptions = {}, host = '127.0.0.1') {
	const connections: OscTcpPort[] = []
	const server = net.createServer((socket) => {
		connections.push(new osc.OscTcpPort({ socket, ...options }))
		server.emit('oscConnection', connections[connections.length - 1])
	})
	await new Promise<void>((resolve) => server.listen(0, host, resolve))
	cleanup.push(async () => {
		for (const c of connections) c.socket!.destroy()
		await new Promise((resolve) => server.close(resolve))
	})
	return { server, port: (server.address() as AddressInfo).port }
}

/** Opens a client OscTcpPort to the given port, resolving once it is connected */
async function connectClient(port: number, options: OscTcpPortOptions = {}): Promise<OscTcpPort> {
	const client = new osc.OscTcpPort({ address: '127.0.0.1', port, ...options })
	const ready = nextEvent(client, 'ready')
	client.open()
	await ready
	cleanup.push(() => client.socket!.destroy())
	return client
}

type FakeSocket = net.Socket & { write: Mock; end: Mock; destroy: Mock; connect: Mock }

/** A stand-in for a net.Socket */
function fakeSocket(): FakeSocket {
	return Object.assign(new EventEmitter(), {
		write: vi.fn(),
		end: vi.fn(),
		destroy: vi.fn(),
		connect: vi.fn(),
		writable: true,
		destroyed: false,
	}) as unknown as FakeSocket
}

describe('OscTcpPort', () => {
	test('is an OscStreamPort, with a default address but no default port', () => {
		const port = new osc.OscTcpPort({})
		expect(port).toBeInstanceOf(osc.OscStreamPort)
		expect(port.options).toEqual({ framing: 'slip', address: '127.0.0.1' })
	})

	test('opening without a port, given or in the options, emits an error', () => {
		const port = new osc.OscTcpPort({})
		const onError = vi.fn()
		port.on('error', onError)
		port.open()
		expect(onError.mock.calls[0][0].message).toBe('No port to connect to. Pass one to open(), or set the port option.')
		expect(port.socket).toBeUndefined()
	})

	test('keeps the given address and port, including port 0', () => {
		expect(new osc.OscTcpPort({ address: '10.0.0.1', port: 0 }).options).toMatchObject({ address: '10.0.0.1', port: 0 })
	})

	test('can be constructed without options, and copies the options it is given', () => {
		expect(new osc.OscTcpPort().options).toEqual({ framing: 'slip', address: '127.0.0.1' })

		const options = { port: 0 }
		new osc.OscTcpPort(options)
		expect(options).toEqual({ port: 0 })
	})

	test('sends a message from a client to a server', async () => {
		const { server, port } = await startServer()
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port)

		const [serverPort] = await connection
		const received = nextEvent(serverPort, 'message')
		client.send(message)
		const [msg, timeTag, info] = await received

		expect(msg).toEqual(receivedMessage)
		expect(timeTag).toBeUndefined()
		expect(info).toBeUndefined()
	})

	test('sends a message from a server to a client', async () => {
		const { server, port } = await startServer()
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port)
		const [serverPort] = await connection

		const received = nextEvent(client, 'message')
		serverPort.send(message)
		expect((await received)[0]).toEqual(receivedMessage)
	})

	test('sends several messages, which arrive in order', async () => {
		const { server, port } = await startServer()
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port)
		const [serverPort] = await connection

		const addresses: string[] = []
		const done = new Promise<void>((resolve) => {
			serverPort.on('message', (msg: OscMessage) => {
				addresses.push(msg.address)
				if (addresses.length === 50) resolve()
			})
		})
		for (let i = 0; i < 50; i++) client.send({ address: `/msg/${i}`, args: [] })
		await done

		expect(addresses).toEqual(Array.from({ length: 50 }, (_, i) => `/msg/${i}`))
	})

	test("with framing 'none', receives unframed packets", async () => {
		const { server, port } = await startServer({ framing: 'none' })
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port)
		const [serverPort] = await connection

		const received = nextEvent(serverPort, 'message')
		client.socket!.write(Buffer.from(osc.writeOscPacket(message)))
		expect((await received)[0]).toEqual(receivedMessage)
	})

	test("with framing 'none' on both ends, sends and receives unframed packets", async () => {
		const { server, port } = await startServer({ framing: 'none' })
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port, { framing: 'none' })
		const [serverPort] = await connection

		const raw = nextEvent(serverPort, 'raw')
		const received = nextEvent(serverPort, 'message')
		client.send(message)
		expect(toArray((await raw)[0])).toEqual(toArray(osc.writeOscPacket(message)))
		expect((await received)[0]).toEqual(receivedMessage)
	})

	test("with framing 'none', splits packets that arrive back to back in one chunk", async () => {
		const { server, port } = await startServer({ framing: 'none' })
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port)
		const [serverPort] = await connection

		const first = osc.writeOscPacket({ address: '/a', args: [1, 'x'] })
		// A message with no type tag string, as older implementations send
		const second = Uint8Array.from([...Buffer.from('/b'), 0, 0])
		const bundle = osc.writeOscPacket({ timeTag: { raw: [0, 1] }, packets: [{ address: '/c', args: [] }] })

		const raws: number[][] = []
		serverPort.on('raw', (data: Uint8Array) => raws.push(toArray(data)))
		const addresses: string[] = []
		const done = new Promise<void>((resolve) => {
			serverPort.on('message', (msg: OscMessage) => {
				addresses.push(msg.address)
				if (addresses.length === 3) resolve()
			})
		})
		client.socket!.write(Buffer.concat([first, second, bundle]))
		await done

		expect(addresses).toEqual(['/a', '/b', '/c'])
		expect(raws).toEqual([toArray(first), toArray(second), toArray(bundle)])
	})

	test("with framing 'none', data that can't be decoded after a good packet emits decodeError", () => {
		const socket = fakeSocket()
		const port = new osc.OscTcpPort({ socket, framing: 'none' })
		const onMessage = vi.fn()
		const onDecodeError = vi.fn()
		port.on('message', onMessage)
		port.on('decodeError', onDecodeError)
		socket.emit('data', Buffer.concat([osc.writeOscPacket(message), Buffer.from([1, 2, 3, 4])]))
		expect(onMessage).toHaveBeenCalledWith(receivedMessage, undefined, undefined)
		expect(onDecodeError).toHaveBeenCalledTimes(1)
	})

	test("with framing 'size-count' on both ends, sends and receives packets prefixed with their size", async () => {
		const { server, port } = await startServer({ framing: 'size-count' })
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port, { framing: 'size-count' })
		const [serverPort] = await connection

		const addresses: string[] = []
		const done = new Promise<void>((resolve) => {
			serverPort.on('message', (msg: OscMessage) => {
				addresses.push(msg.address)
				if (addresses.length === 20) resolve()
			})
		})
		for (let i = 0; i < 20; i++) client.send({ address: `/msg/${i}`, args: [i] })
		await done
		expect(addresses).toEqual(Array.from({ length: 20 }, (_, i) => `/msg/${i}`))
	})

	test('open connects to the address and port given to open', async () => {
		const { port } = await startServer()
		const client = new osc.OscTcpPort({ address: '127.0.0.2', port: 1 })
		const ready = nextEvent(client, 'ready')
		client.open('127.0.0.1', port)
		await ready
		cleanup.push(() => client.socket!.destroy())
		expect(client.socket!.remotePort).toBe(port)
	})

	test('emits close, and whether it was due to an error, when the connection ends', async () => {
		const { server, port } = await startServer()
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port)
		const [serverPort] = await connection

		const closed = nextEvent(serverPort, 'close')
		client.close()
		expect(await closed).toEqual([false])
	})

	test('close closes the connection fully, even if the other end never closes its side', async () => {
		// A server that leaves its side of a connection open when the client ends its side
		const sockets: net.Socket[] = []
		const server = net.createServer({ allowHalfOpen: true }, (socket) => sockets.push(socket))
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		cleanup.push(async () => {
			for (const s of sockets) s.destroy()
			await new Promise((resolve) => server.close(resolve))
		})

		const client = await connectClient((server.address() as AddressInfo).port)
		const closed = nextEvent(client, 'close')
		client.close()
		await closed
		expect(client.socket!.destroyed).toBe(true)
	})

	test('reconnecting with open emits each event once', async () => {
		const { server, port } = await startServer()
		const client = new osc.OscTcpPort({ address: '127.0.0.1', port })
		cleanup.push(() => client.socket!.destroy())
		const received = vi.fn()
		const closed = vi.fn()
		client.on('message', received)
		client.on('close', closed)

		for (let i = 0; i < 3; i++) {
			const connection = nextEvent(server, 'oscConnection')
			const ready = nextEvent(client, 'ready')
			client.open()
			await ready
			const [serverPort] = await connection

			const message = nextEvent(client, 'message')
			serverPort.send({ address: '/round', args: [i] })
			await message

			const close = nextEvent(client, 'close')
			client.socket!.destroy()
			await close
		}

		expect(received).toHaveBeenCalledTimes(3)
		expect(closed).toHaveBeenCalledTimes(3)
	})

	test('emits connection errors', async () => {
		// Find a port with nothing listening on it
		const { port } = await startServer()
		await cleanup.pop()!()

		const client = new osc.OscTcpPort({ address: '127.0.0.1', port })
		const error = nextEvent(client, 'error')
		client.open()
		expect((await error)[0].code).toBe('ECONNREFUSED')
	})

	test("emits open, to the application's listeners, before ready", async () => {
		const { port } = await startServer()
		const client = new osc.OscTcpPort({ address: '127.0.0.1', port })
		const events: string[] = []
		client.on('open', () => events.push('open'))
		const ready = nextEvent(client, 'ready')
		client.on('ready', () => events.push('ready'))
		client.open()
		await ready
		cleanup.push(() => client.socket!.destroy())
		expect(events).toEqual(['open', 'ready'])
	})

	test('a packet cut short by a lost connection is not joined to the first packet after reconnecting', async () => {
		const { server, port } = await startServer()
		const client = new osc.OscTcpPort({ address: '127.0.0.1', port })
		cleanup.push(() => client.socket!.destroy())
		const received: string[] = []
		client.on('message', (msg) => received.push(msg.address))

		// The server sends the start of a packet, then the connection drops
		let connection = nextEvent(server, 'oscConnection')
		let ready = nextEvent(client, 'ready')
		client.open()
		await ready
		let [serverPort] = await connection
		const partial = slip.encode(osc.writeOscPacket({ address: '/first' }))
		const data = nextEvent(client, 'data')
		serverPort.socket!.write(partial.subarray(0, partial.length - 1))
		await data
		const closed = nextEvent(client, 'close')
		serverPort.socket!.destroy()
		await closed

		connection = nextEvent(server, 'oscConnection')
		ready = nextEvent(client, 'ready')
		client.open()
		await ready
		;[serverPort] = await connection
		const message = nextEvent(client, 'message')
		// A SLIP packet starts with END too, which would otherwise finish the stale one
		serverPort.send({ address: '/second' })
		await message

		expect(received).toEqual(['/second'])
	})

	test('a server connection, already connected, emits open and ready once constructed', async () => {
		const { server, port } = await startServer()
		const events: string[] = []
		const ready = new Promise<OscTcpPort>((resolve) => {
			server.once('oscConnection', (serverPort: OscTcpPort) => {
				serverPort.on('open', () => events.push('open'))
				serverPort.on('ready', () => {
					events.push('ready')
					resolve(serverPort)
				})
			})
		})
		const client = await connectClient(port)
		const serverPort = await ready
		expect(events).toEqual(['open', 'ready'])

		const received = nextEvent(serverPort, 'message')
		client.send(message)
		expect((await received)[0]).toEqual(receivedMessage)
	})

	describe('with an existing socket', () => {
		test('listens to the socket immediately', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			expect(port.socket).toBe(socket)
			for (const event of ['data', 'error', 'close', 'connect']) {
				expect(socket.listenerCount(event)).toBe(1)
			}
		})

		test('emits open once constructed, and ready only when a socket that is still connecting connects', async () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			const events: unknown[][] = []
			port.on('open', (s) => events.push(['open', s]))
			port.on('ready', () => events.push(['ready']))
			await new Promise((resolve) => process.nextTick(resolve))
			expect(events).toEqual([['open', socket]])
			socket.emit('connect')
			expect(events).toEqual([['open', socket], ['ready']])
		})

		test('emits data, error, close and ready events from the socket', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			const events: unknown[][] = []
			for (const event of ['message', 'error', 'close', 'ready']) {
				;(port as any).on(event, (...args: unknown[]) => events.push([event, ...args]))
			}

			socket.emit('data', Buffer.from(slip.encode(osc.writeOscPacket(message))))
			const err = new Error('boom')
			socket.emit('error', err)
			socket.emit('close', true)
			socket.emit('connect')

			expect(events).toEqual([
				['message', receivedMessage, undefined, undefined],
				['error', err],
				['close', true],
				['ready'],
			])
		})

		test('open reconnects the existing socket', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket, address: '10.0.0.1', port: 9000 })
			port.open()
			expect(socket.connect).toHaveBeenCalledWith(9000, '10.0.0.1')
		})

		test('open listens to the socket only once', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket, port: 9000 })
			port.open()
			port.open()
			for (const event of ['data', 'error', 'close', 'connect']) {
				expect(socket.listenerCount(event)).toBe(1)
			}
		})

		test('sendRaw writes the bytes to the socket, as they are', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			const bytes = new Uint8Array([1, 2, 3])
			port.sendRaw(bytes)
			expect(socket.write).toHaveBeenCalledWith(bytes, expect.any(Function))
		})

		test('sendRaw emits an error, and writes nothing, once the socket is no longer writable', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)
			socket.writable = false
			port.sendRaw(new Uint8Array([1]))
			expect(socket.write).not.toHaveBeenCalled()
			expect(onError.mock.calls[0][0].message).toContain("Can't send packets on a closed port")
		})

		test('sendRaw emits write errors', () => {
			const socket = fakeSocket()
			const err = new Error('write failed')
			socket.write.mockImplementation(() => {
				throw err
			})
			const port = new osc.OscTcpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)
			port.sendRaw(new Uint8Array([1]))
			expect(onError).toHaveBeenCalledWith(err)
		})

		test('close ends the socket, and destroys it once what was sent has been flushed', () => {
			const socket = fakeSocket()
			new osc.OscTcpPort({ socket }).close()
			expect(socket.end).toHaveBeenCalledTimes(1)
			expect(socket.destroy).not.toHaveBeenCalled()
			socket.end.mock.calls[0][0]()
			expect(socket.destroy).toHaveBeenCalledTimes(1)
		})

		test('close does nothing to a socket that is already destroyed', () => {
			const socket = fakeSocket()
			;(socket as { destroyed: boolean }).destroyed = true
			new osc.OscTcpPort({ socket }).close()
			expect(socket.end).not.toHaveBeenCalled()
		})

		test('sendRaw leaves a write error reported by the socket to its error event', () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)
			port.sendRaw(new Uint8Array([1]))
			socket.write.mock.calls[0][1](new Error('EPIPE'))
			expect(onError).not.toHaveBeenCalled()
		})

		test('sendAsync resolves once written, and rejects if writing fails, without emitting an error', async () => {
			const socket = fakeSocket()
			const port = new osc.OscTcpPort({ socket })
			const onError = vi.fn()
			port.on('error', onError)

			const sent = port.sendAsync(message)
			expect(toArray(socket.write.mock.calls[0][0])).toEqual(toArray(slip.encode(osc.writeOscPacket(message))))
			socket.write.mock.calls[0][1]()
			await sent

			const failed = port.sendAsync(message)
			const err = new Error('EPIPE')
			socket.write.mock.calls[1][1](err)
			await expect(failed).rejects.toBe(err)

			await expect(port.sendAsync({ address: 'bad' })).rejects.toThrow('An OSC message must contain a valid address')
			socket.writable = false
			await expect(port.sendAsync(message)).rejects.toThrow("Can't send packets on a closed port")
			expect(onError).not.toHaveBeenCalled()
		})
	})

	test('send takes only the packet, and is typed so', () => {
		const socket = fakeSocket()
		const port = new osc.OscTcpPort({ socket })
		port.send(message)
		expect(socket.write).toHaveBeenCalledTimes(1)

		const typeChecks = () => {
			// @ts-expect-error TCP sends to the connected peer, so takes no address or port
			port.send(message, '10.0.0.1', 9000)
		}
		expect(typeChecks).toBeTypeOf('function')
	})

	test('sending before open emits an error', () => {
		const port = new osc.OscTcpPort({})
		const onError = vi.fn()
		port.on('error', onError)
		port.send(message)
		expect(onError.mock.calls[0][0].message).toContain("Can't send packets on a closed port")
	})

	test('close does nothing without a socket', () => {
		expect(() => new osc.OscTcpPort({}).close()).not.toThrow()
	})

	test.skipIf(!ipv6Available)('sends a message over IPv6', async () => {
		const { server, port } = await startServer({}, '::1')
		const connection = nextEvent(server, 'oscConnection')
		const client = await connectClient(port, { address: '::1' })
		const [serverPort] = await connection

		const received = nextEvent(serverPort, 'message')
		client.send(message)
		expect((await received)[0]).toEqual(receivedMessage)
		expect(client.socket!.remoteFamily).toBe('IPv6')
	})
})

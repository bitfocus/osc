/*
 * osc.js: An Open Sound Control library for Node.js
 *
 * The Node.js UDP transport.
 *
 * Copyright 2014-2016, Colin Clark
 * Licensed under either the MIT or the GPL-2.0 license.
 */

import dgram from 'node:dgram'
import net from 'node:net'
import { closedPortError, OscPort, type OscPortOptions } from './port.js'
import type { OscPacketInput } from './types.js'

export interface OscUdpPortOptions extends OscPortOptions {
	/**
	 * The type of socket: 'udp4' for IPv4, or 'udp6' for IPv6. Defaults to 'udp6' when localAddress is an IPv6
	 * address (such as '::'), and 'udp4' otherwise.
	 */
	type?: dgram.SocketType
	/**
	 * Let other sockets bind to the same address and port (SO_REUSEADDR), such as other programs listening for the same
	 * multicast or broadcast packets. Defaults to false.
	 */
	reuseAddr?: boolean
	/**
	 * For a udp6 socket, use only IPv6. By default a udp6 socket bound to '::' is dual-stack, receiving IPv4 packets
	 * too (from IPv4-mapped addresses, such as '::ffff:192.0.2.1'), and sending to IPv4 addresses.
	 */
	ipv6Only?: boolean
	/**
	 * The local address to bind to. Defaults to all addresses: '0.0.0.0' for a udp4 socket, or '::' for udp6 (which,
	 * dual-stack, is all IPv4 addresses too). Binding to a loopback address such as '127.0.0.1' receives only from this
	 * machine, and can send only to it.
	 */
	localAddress?: string
	/** The local port to bind to. Defaults to 0, any free port; set it to receive packets sent to a known port. */
	localPort?: number
	/** The address to send to, when send() isn't given one. With neither, sending fails. */
	remoteAddress?: string
	/** The port to send to, when send() isn't given one. With neither, sending fails. */
	remotePort?: number
	/** Whether to allow sending to broadcast addresses. Broadcast is IPv4 only, so needs a udp4 socket. */
	broadcast?: boolean
	/** The time to live (number of hops) for multicast packets */
	multicastTTL?: number
	/** The multicast groups to join, each optionally on a given interface */
	multicastMembership?: string | Array<string | { address: string; interface?: string }>
	/**
	 * An existing socket to use, instead of creating one. It is your job to configure and bind it; the port is opened
	 * immediately, and passes on the socket's messages and errors.
	 */
	socket?: dgram.Socket
}

/**
 * Sends and receives OSC packets over UDP.
 *
 * After closing, the port can be opened again.
 */
export class OscUdpPort extends OscPort<dgram.RemoteInfo> {
	declare readonly options: OscUdpPortOptions
	#socket: dgram.Socket | undefined

	/** The port's socket, while it is open */
	get socket(): dgram.Socket | undefined {
		return this.#socket
	}

	constructor(options?: OscUdpPortOptions) {
		super(options)

		this.options.localAddress = this.options.localAddress || (this.options.type === 'udp6' ? '::' : '0.0.0.0')
		this.options.localPort = this.options.localPort !== undefined ? this.options.localPort : 0

		const socket = (this.#socket = this.options.socket)
		if (socket) {
			socket.on('error', (error) => this.emit('error', error))
			this.listen(socket)

			// Once the constructor has returned, so that the listeners added to the new port hear them
			process.nextTick(() => {
				// Unless it was closed straight away
				if (this.#socket !== socket) return
				this.emit('open', socket)
				this.emit('ready')
			})
		}
	}

	override open(): void {
		if (this.#socket) {
			return
		}

		const socket = (this.#socket = dgram.createSocket({
			type: this.socketType(),
			ipv6Only: this.options.ipv6Only,
			reuseAddr: this.options.reuseAddr,
		}))

		let bound = false
		socket.on('error', (error) => {
			if (!bound && this.#socket === socket) {
				// Binding failed (eg EADDRINUSE). Forget the socket, so that open() can try again.
				this.#socket = undefined
				socket.close()
			}
			this.emit('error', error)
		})

		socket.bind(this.options.localPort, this.options.localAddress, () => {
			bound = true
			this.setupMulticast(socket)

			if (this.options.broadcast) {
				socket.setBroadcast(this.options.broadcast)
			}

			this.listen(socket)
			this.emit('open', socket)
			this.emit('ready')
		})
	}

	/** The type of socket the options describe; for a socket given in the options, the type option says what it is */
	private socketType(): dgram.SocketType {
		if (this.options.type) return this.options.type
		return net.isIPv6(this.options.localAddress as string) ? 'udp6' : 'udp4'
	}

	private listen(socket: dgram.Socket): void {
		socket.on('message', (msg, rinfo) => {
			this.emit('data', msg, rinfo)
		})

		socket.on('close', () => {
			// The socket may have been closed by something other than close()
			if (this.#socket === socket) this.#socket = undefined
			this.emit('close')
		})
	}

	/**
	 * Sends a packet, to the given address and port or else the remoteAddress and remotePort options. An invalid packet
	 * isn't sent, and emits an error, as does failing to send it.
	 */
	override send(packet: OscPacketInput, address?: string, port?: number): void {
		super.send(packet, address, port)
	}

	/**
	 * Sends a packet, as send() does, resolving once it has been sent, and rejecting if it is invalid or sending it
	 * fails, rather than emitting an error.
	 */
	override async sendAsync(packet: OscPacketInput, address?: string, port?: number): Promise<void> {
		return super.sendAsync(packet, address, port)
	}

	/**
	 * Sends encoded bytes, to the given address and port or else those in the options. From a dual-stack udp6 socket,
	 * an IPv4 address is sent to as its IPv4-mapped IPv6 address.
	 */
	override sendRaw(encoded: Uint8Array | ArrayLike<number>, address?: string, port?: number): void {
		this.#send(encoded, address, port, (err) => {
			if (err) this.emit('error', err)
		})
	}

	/** Sends encoded bytes, as sendRaw() does, resolving once they have been sent, and rejecting if that fails */
	override async sendRawAsync(encoded: Uint8Array | ArrayLike<number>, address?: string, port?: number): Promise<void> {
		return new Promise((resolve, reject) => {
			this.#send(encoded, address, port, (err) => (err ? reject(err) : resolve()))
		})
	}

	/** Sends bytes, calling back once they have been sent, or with an error (straight away, if they can't be sent) */
	#send(
		encoded: Uint8Array | ArrayLike<number>,
		address: string | undefined,
		port: number | undefined,
		callback: (err?: Error | null) => void
	): void {
		if (!this.#socket) {
			callback(closedPortError())
			return
		}

		address = address || this.options.remoteAddress
		port = port !== undefined ? port : this.options.remotePort
		if (!address || port === undefined) {
			callback(
				new Error(
					'No address or port to send to. Pass them to send(), or set the remoteAddress and remotePort options.'
				)
			)
			return
		}

		const bytes = ArrayBuffer.isView(encoded) ? encoded : Uint8Array.from(encoded)

		// A dual-stack udp6 socket reaches IPv4 hosts at their IPv4-mapped IPv6 addresses
		if (this.socketType() === 'udp6' && !this.options.ipv6Only && net.isIPv4(address)) {
			address = '::ffff:' + address
		}

		try {
			this.#socket.send(bytes, 0, bytes.byteLength, port, address, callback)
		} catch (err) {
			// dgram throws for some bad arguments, such as an out of range port
			callback(err as Error)
		}
	}

	close(): void {
		const socket = this.#socket
		if (socket) {
			// Forget the socket straight away, so that sending fails as for a closed port, and open() makes a new one
			this.#socket = undefined
			socket.close()
		}
	}

	private setupMulticast(socket: dgram.Socket): void {
		if (this.options.multicastTTL !== undefined) {
			socket.setMulticastTTL(this.options.multicastTTL)
		}

		if (this.options.multicastMembership) {
			const memberships =
				typeof this.options.multicastMembership === 'string'
					? [this.options.multicastMembership]
					: this.options.multicastMembership

			for (const addr of memberships) {
				if (typeof addr === 'string') {
					socket.addMembership(addr)
				} else {
					socket.addMembership(addr.address, addr.interface)
				}
			}
		}
	}
}

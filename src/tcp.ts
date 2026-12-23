/*
 * osc.js: An Open Sound Control library for Node.js
 *
 * The Node.js TCP transport.
 *
 * Copyright 2014-2016, Colin Clark
 * Licensed under either the MIT or the GPL-2.0 license.
 */

import net from 'node:net'
import { closedPortError, OscStreamPort, type OscStreamPortOptions } from './port.js'
import type { OscPacketInput } from './types.js'

export interface OscTcpPortOptions extends OscStreamPortOptions {
	/** The address to connect to. Defaults to 127.0.0.1. */
	address?: string
	/** The port to connect to, when open() isn't given one. With neither, opening fails. */
	port?: number
	/**
	 * An existing socket to use, such as one accepted by a net.Server. The port listens to it immediately, and emits open
	 * once constructed, and ready then too if the socket is already connected, or else once it connects.
	 */
	socket?: net.Socket
}

/**
 * Sends and receives OSC packets over a TCP connection, framed as given by the framing option (SLIP by default).
 */
export class OscTcpPort extends OscStreamPort<undefined> {
	declare readonly options: OscTcpPortOptions
	#socket: net.Socket | undefined
	#listeningTo: net.Socket | undefined

	/** The port's socket, once it has one */
	get socket(): net.Socket | undefined {
		return this.#socket
	}

	constructor(options?: OscTcpPortOptions) {
		super(options)

		const o = this.options

		o.address = o.address || '127.0.0.1'

		const socket = (this.#socket = this.options.socket)
		if (socket) {
			this.listen(socket)

			// Once the constructor has returned, so that the listeners added to the new port hear them
			process.nextTick(() => {
				this.emit('open', socket)
				// A socket that is still connecting emits ready when it connects
				if (socket.readyState === 'open') this.emit('ready')
			})
		}
	}

	/** Connects to the given address and port, or else those in the options */
	override open(address?: string, port?: number): void {
		const o = this.options
		address = address || o.address
		port = port !== undefined ? port : o.port
		if (port === undefined) {
			this.emit('error', new Error('No port to connect to. Pass one to open(), or set the port option.'))
			return
		}

		// A new connection is a new stream, which mustn't be read as a continuation of a packet cut short on the old one
		this.resetDecoder()

		if (!this.#socket) {
			this.#socket = net.connect({
				port: port,
				host: address,
			})
		} else {
			this.#socket.connect(port, address as string)
		}

		this.listen(this.#socket)
		this.emit('open', this.#socket)
	}

	private listen(socket: net.Socket): void {
		// open() reconnects the same socket, which is already being listened to
		if (this.#listeningTo === socket) return
		this.#listeningTo = socket

		socket.on('data', (msg) => {
			// Data is only a string if an encoding has been set on the socket, which would break decoding the framing anyway
			this.emit('data', msg as Buffer, undefined)
		})

		socket.on('error', (err) => {
			this.emit('error', err)
		})

		socket.on('close', (hadError) => {
			this.emit('close', hadError)
		})

		socket.on('connect', () => {
			this.emit('ready')
		})
	}

	/** Sends a packet to the connected peer. An invalid packet isn't sent, and emits an error. */
	override send(packet: OscPacketInput): void {
		super.send(packet)
	}

	/**
	 * Sends a packet, as send() does, resolving once it has been written to the connection, and rejecting if it is
	 * invalid, the port isn't open, or writing it fails, rather than emitting an error. The connection breaking is still
	 * an error event.
	 */
	override async sendAsync(packet: OscPacketInput): Promise<void> {
		return super.sendAsync(packet)
	}

	override sendRaw(encoded: Uint8Array): void {
		// A write that fails because the connection broke is reported by the socket's own error event
		this.#write(encoded, (err, fromSocket) => {
			if (err && !fromSocket) this.emit('error', err)
		})
	}

	override async sendRawAsync(encoded: Uint8Array): Promise<void> {
		return new Promise((resolve, reject) => {
			this.#write(encoded, (err) => (err ? reject(err) : resolve()))
		})
	}

	/** Writes bytes, calling back once they have been written, or with an error (and whether the socket reported it) */
	#write(encoded: Uint8Array, callback: (err: Error | undefined, fromSocket: boolean) => void): void {
		// Not yet opened, or closed (by close(), or by the other end). A socket that is still connecting is writable, and
		// sends what is written once it connects.
		if (!this.#socket || !this.#socket.writable) {
			callback(closedPortError(), false)
			return
		}

		try {
			this.#socket.write(encoded, (err) => callback(err ?? undefined, true))
		} catch (err) {
			callback(err as Error, false)
		}
	}

	/**
	 * Closes the connection: anything already sent is flushed, and then the socket is destroyed, so that the connection
	 * is closed in both directions, without waiting for the other end to close its side. No more data is received.
	 * The port can be opened again.
	 */
	close(): void {
		const socket = this.#socket
		if (socket && !socket.destroyed) {
			socket.end(() => socket.destroy())
		}
	}
}

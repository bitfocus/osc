/*
 * osc.js: An Open Sound Control library for Node.js
 *
 * Cross-platform base transport library for osc.js.
 *
 * Copyright 2014-2016, Colin Clark
 * Licensed under either the MIT or the GPL-2.0 license.
 */

import { EventEmitter } from 'node:events'
import { byteArray, readOscPacket, readOscPacketWithLength, writeOscPacket, type ByteSource } from './osc.js'
import * as sizeCount from './size-count.js'
import * as slip from './slip.js'
import type { OscBundle, OscMessage, OscOptions, OscPacket, OscPacketInput, OscReadTimeTag } from './types.js'

/**
 * The events emitted by an OscPort. `TInfo` is the information about where a packet came from that the transport passes
 * along, such as the remote address and port of a UDP datagram.
 */
export interface OscPortEvents<TInfo = unknown> {
	/** The port is ready to send and receive */
	ready: []
	/** The underlying connection has been opened (emitted by transports, before ready) */
	open: [socket: unknown]
	/** The underlying connection has closed. TCP passes whether this was due to an error. */
	close: [hadError?: boolean]
	/**
	 * Something went wrong with the port, such as a socket error, or send() failing (an invalid packet, or a closed
	 * port); sendAsync() reports its failures to its caller instead. Errors in the data
	 * received are emitted as decodeError instead, so that a bad packet from the network can't crash the process.
	 */
	error: [error: Error]
	/**
	 * Data received couldn't be decoded: a malformed packet, or (for stream transports) a framing error, such as an
	 * oversized packet. The data is dropped. Unlike error, nothing happens if this has no listener.
	 */
	decodeError: [error: Error, info: TInfo | undefined]
	/** Raw data received by the transport, to be decoded. Transports emit this. */
	data: [data: ByteSource, info: TInfo | undefined]
	/** The bytes of each packet received */
	raw: [data: Uint8Array, info: TInfo | undefined]
	/** Each packet received, whether a message or a bundle */
	osc: [packet: OscPacket, info: TInfo | undefined]
	/** Each message received, including those inside bundles (along with the time tag of their bundle) */
	message: [message: OscMessage, timeTag: OscReadTimeTag | undefined, info: TInfo | undefined]
	/** Each bundle received, including nested bundles (along with the time tag of their parent bundle) */
	bundle: [bundle: OscBundle, timeTag: OscReadTimeTag | undefined, info: TInfo | undefined]
}

export type OscPortOptions = OscOptions

// Unsupported, non-API function.
export function firePacketEvents<TInfo>(
	port: OscPort<TInfo>,
	packet: OscPacket,
	timeTag: OscReadTimeTag | undefined,
	packetInfo: TInfo | undefined
): void {
	if ((packet as OscMessage).address) {
		port.emit('message', packet as OscMessage, timeTag, packetInfo)
	} else {
		fireBundleEvents(port, packet as OscBundle, timeTag, packetInfo)
	}
}

// Unsupported, non-API function.
export function fireBundleEvents<TInfo>(
	port: OscPort<TInfo>,
	bundle: OscBundle,
	timeTag: OscReadTimeTag | undefined,
	packetInfo: TInfo | undefined
): void {
	port.emit('bundle', bundle, timeTag, packetInfo)
	for (let i = 0; i < bundle.packets.length; i++) {
		const packet = bundle.packets[i]
		firePacketEvents(port, packet, bundle.timeTag, packetInfo)
	}
}

/** The error for an attempt to send on a port that isn't open */
export function closedPortError(msg?: string): Error {
	return new Error(msg || "Can't send packets on a closed port. Please open (or reopen) it by calling open().")
}

/** Emits the error for an attempt to send on a port that isn't open */
export function emitClosedPortError(port: OscPort<any>, msg?: string): void {
	port.emit('error', closedPortError(msg))
}

/**
 * The base of all transports, for message-based transports where each chunk of data received is a whole OSC packet.
 *
 * A transport implements sendRaw(), and emits data events for the data it receives (and ready, close and error as
 * appropriate). It can also implement sendRawAsync(), so that sendAsync() can tell when the data has been sent.
 * Encoding, decoding, and the osc, message, bundle and raw events are handled here.
 */
export class OscPort<TInfo = unknown> extends EventEmitter<OscPortEvents<TInfo>> {
	readonly options: OscPortOptions

	constructor(options?: OscPortOptions) {
		super()
		// A copy, so that the defaults filled in by transports aren't written into the caller's object
		this.options = { ...options }
		this.on('data', (data, packetInfo) => this.handleData(data, packetInfo))
	}

	/** Decodes the data a transport has received; OscStreamPort replaces this to reassemble framed packets */
	protected handleData(data: ByteSource, packetInfo: TInfo | undefined): void {
		this.decodePacket(data, packetInfo)
	}

	/**
	 * Sends a packet. Any extra arguments (such as a destination address and port, for UDP) are passed to sendRaw.
	 * An invalid packet isn't sent, and emits an error.
	 */
	send(oscPacket: OscPacketInput, ...args: any[]): void {
		const encoded = this.encodePacket(oscPacket)
		if (!encoded) return

		this.sendRaw(encoded, ...args)
	}

	/**
	 * Sends a packet, like send(), but reports failure to the caller rather than as an error event: the promise rejects
	 * if the packet is invalid, the port is closed, or (for transports that say when data has been sent, such as UDP and
	 * TCP) sending fails, and resolves once the packet has been sent. Errors of the connection itself, such as a TCP
	 * connection breaking, are still error events.
	 */
	async sendAsync(oscPacket: OscPacketInput, ...args: any[]): Promise<void> {
		const encoded = this.encode(oscPacket)
		await this.sendRawAsync(encoded, ...args)
	}

	/** Opens the underlying connection. Transports implement this. */
	open(..._args: any[]): void {
		throw new Error('open is not implemented by this port')
	}

	/** Sends encoded bytes, emitting an error if that fails. Transports implement this. */
	sendRaw(_encoded: Uint8Array, ..._args: any[]): void {
		throw new Error('sendRaw is not implemented by this port')
	}

	/**
	 * Sends encoded bytes, resolving once they have been sent, and rejecting (rather than emitting an error) if that
	 * fails. A transport that can tell when data has been sent implements this; otherwise it calls sendRaw(), and
	 * resolves once that returns, with any failure emitted as an error event.
	 */
	async sendRawAsync(encoded: Uint8Array, ...args: any[]): Promise<void> {
		this.sendRaw(encoded, ...args)
	}

	/**
	 * Encodes a packet (and frames it, for a stream port), as a Buffer, throwing if it isn't valid.
	 */
	protected encode(packet: OscPacketInput): Uint8Array {
		const encoded = writeOscPacket(packet, this.options)
		// A Buffer over the same memory, rather than a copy
		return Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength)
	}

	/**
	 * Encodes a packet, emitting an error (and returning undefined) if it isn't valid.
	 */
	protected encodePacket(packet: OscPacketInput): Uint8Array | undefined {
		try {
			return this.encode(packet)
		} catch (err) {
			this.emit('error', err as Error)
			return undefined
		}
	}

	/**
	 * Decodes a packet, emitting the raw, osc, and message or bundle events, or decodeError if it isn't valid.
	 */
	protected decodePacket(data: ByteSource, packetInfo?: TInfo): void {
		const bytes = byteArray(data)
		this.emit('raw', bytes, packetInfo)

		let packet: OscPacket
		try {
			packet = readOscPacket(bytes, this.options)
		} catch (err) {
			this.emit('decodeError', err as Error, packetInfo)
			return
		}

		this.emitPacket(packet, packetInfo)
	}

	/**
	 * Decodes data holding any number of packets back to back, as an unframed stream may deliver them, emitting the events
	 * for each as decodePacket() does. A bundle has no size of its own, so it takes up the rest of the data. If a packet
	 * can't be decoded, decodeError is emitted, and the rest of the data is dropped.
	 */
	protected decodePackets(data: ByteSource, packetInfo?: TInfo): void {
		const bytes = byteArray(data)
		let offset = 0

		while (offset < bytes.byteLength) {
			const rest = bytes.subarray(offset)

			let packet: OscPacket
			let byteLength: number
			try {
				;({ packet, byteLength } = readOscPacketWithLength(rest, this.options))
			} catch (err) {
				this.emit('raw', rest, packetInfo)
				this.emit('decodeError', err as Error, packetInfo)
				return
			}

			this.emit('raw', rest.subarray(0, byteLength), packetInfo)
			this.emitPacket(packet, packetInfo)
			offset += byteLength
		}
	}

	/** Emits the osc, and message or bundle, events for a packet that has been decoded */
	private emitPacket(packet: OscPacket, packetInfo: TInfo | undefined): void {
		// An exception thrown by a listener is a bug in the application, not bad data, so it is an error
		try {
			this.emit('osc', packet, packetInfo)
			firePacketEvents(this, packet, undefined, packetInfo)
		} catch (err) {
			this.emit('error', err as Error)
		}
	}
}

/**
 * How packets are delimited in a stream:
 * - 'slip': SLIP (RFC 1055) with an END byte at each end of each packet, as OSC 1.1 requires.
 * - 'size-count': each packet prefixed with its size as a big-endian int32, as OSC 1.0 recommended.
 * - 'none': no framing; packets are sent as they are, and each chunk of data received is read as one or more whole
 *   packets, back to back. This conforms to neither version of OSC, and only works while no packet is split across
 *   chunks (small packets), and a bundle comes last in its chunk (as a bundle has no size, it takes up the rest of the
 *   chunk), but some devices expect it.
 */
export type OscStreamFraming = 'slip' | 'size-count' | 'none'

export interface OscStreamPortOptions extends OscPortOptions {
	/** How packets are delimited in the stream, both those sent and those received. Defaults to 'slip'. */
	framing?: OscStreamFraming
}

/** Something that reassembles packets from a stream, such as slip.Decoder or sizeCount.Decoder */
export interface OscStreamDecoder {
	decode(data: Uint8Array): void
	/** Discards any partly received packet, for a new stream */
	reset(): void
}

/**
 * The base of stream-based transports, such as TCP. Outgoing packets are framed, and incoming packets are reassembled
 * from data that may arrive split across chunks, as given by the framing option.
 */
export class OscStreamPort<TInfo = unknown> extends OscPort<TInfo> {
	declare readonly options: OscStreamPortOptions
	/** Reassembles received packets; undefined for framing 'none' */
	private decoder: OscStreamDecoder | undefined
	// The packet info of the data being fed to the decoder, for the messages it completes
	#framedPacketInfo: TInfo | undefined

	constructor(options?: OscStreamPortOptions) {
		super(options)
		const o = this.options
		o.framing = o.framing ?? 'slip'

		const onMessage = (msg: Uint8Array) => this.decodePacket(msg, this.#framedPacketInfo)
		const onError = (message: string) => this.emit('decodeError', new Error(message), this.#framedPacketInfo)

		switch (o.framing) {
			case 'slip':
				this.decoder = new slip.Decoder({ onMessage, onError: (_msgBuffer, message) => onError(message) })
				break
			case 'size-count':
				this.decoder = new sizeCount.Decoder({ onMessage, onError })
				break
			case 'none':
				this.decoder = undefined
				break
			default:
				throw new Error(`Unknown framing: ${String(o.framing)}. It must be 'slip', 'size-count' or 'none'`)
		}
	}

	/**
	 * Discards any partly received packet. A transport calls this when it starts a new stream, such as when reconnecting,
	 * so that the end of a packet cut short on the old connection isn't joined to the start of the new one.
	 */
	protected resetDecoder(): void {
		this.decoder?.reset()
	}

	protected override handleData(data: ByteSource, packetInfo: TInfo | undefined): void {
		if (this.decoder) {
			this.decodeFramedData(data, packetInfo)
		} else {
			this.decodePackets(data, packetInfo)
		}
	}

	protected override encode(packet: OscPacketInput): Uint8Array {
		const encoded = writeOscPacket(packet, this.options)
		let framed: Uint8Array
		switch (this.options.framing) {
			case 'slip':
				framed = slip.encode(encoded)
				break
			case 'size-count':
				framed = sizeCount.encode(encoded)
				break
			default:
				framed = encoded
				break
		}
		return Buffer.from(framed.buffer, framed.byteOffset, framed.byteLength)
	}

	/**
	 * Feeds received data to the decoder. Packets it completes are given this data's packet info.
	 */
	private decodeFramedData(data: ByteSource, packetInfo?: TInfo): void {
		this.#framedPacketInfo = packetInfo
		try {
			this.decoder?.decode(byteArray(data))
		} finally {
			this.#framedPacketInfo = undefined
		}
	}
}

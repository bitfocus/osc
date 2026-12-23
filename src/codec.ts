/*
 * osc.js: An Open Sound Control library for Node.js
 *
 * '@companion-app/osc/codec': encoding and decoding OSC packets, without a port.
 */

export {
	readOscMessage,
	readOscPacket,
	readOscPacketWithLength,
	writeOscBundle,
	writeOscMessage,
	writeOscPacket,
} from './osc.js'

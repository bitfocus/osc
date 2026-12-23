/*
 * osc.js: An Open Sound Control library for Node.js
 *
 * The encoder and decoder. This avoids Node-only APIs (other than nativeBuffer), so it can run in a browser.
 *
 * Copyright 2014-2016, Colin Clark
 * Licensed under either the MIT or the GPL-2.0 license.
 */

import type {
	DataCollection,
	OffsetState,
	OscArgument,
	OscArgumentInput,
	OscArgumentType,
	OscBinaryInput,
	OscBundle,
	OscBundleInput,
	OscColor,
	OscMessage,
	OscMessageInput,
	OscMetaArgument,
	OscMetaArgumentInput,
	OscOptions,
	OscPacket,
	OscPacketInput,
	OscReadTimeTag,
	OscTimeTag,
} from './types.js'

export const SECS_70YRS = 2208988800
export const TWO_32 = 4294967296

export const defaults: OscOptions = {
	strictTypes: false,
}

const textDecoder = new TextDecoder('utf-8')
const textEncoder = new TextEncoder()

/** Anything that can be wrapped as bytes: an ArrayBuffer, a typed array or DataView, or an array of octets */
export type ByteSource = ArrayBuffer | ArrayBufferView | ArrayLike<number>

/** Describes a value for an error message; unlike JSON.stringify alone, this copes with bigints */
function describeValue(value: unknown): string {
	return String(JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v), 2))
}

/**
 * Clamps a number to an integer range, so that out of range values are written as the nearest value that fits, rather
 * than wrapping around. Fractions are truncated. NaN has no integer value, so it throws, rather than being written as 0.
 */
function clampInteger(val: number, min: number, max: number, what: string): number {
	if (Number.isNaN(val)) throw new Error(`${what} can't be NaN`)
	return Math.min(max, Math.max(min, Math.trunc(val)))
}

const INT64_MIN = -(2n ** 63n)
const INT64_MAX = 2n ** 63n - 1n

/**
 * Converts a number or bigint to an int64 value, clamped to its range (with fractions truncated; NaN throws).
 * Numeric strings, such as values from a config field, are accepted too; integer strings are read exactly, even beyond
 * the precision of a number. Anything else throws, rather than being written as some arbitrary value.
 */
function toInt64(val: unknown): bigint {
	let num: number
	if (typeof val === 'bigint') {
		return clampInt64(val)
	} else if (typeof val === 'number') {
		num = val
	} else if (typeof val === 'string' && /^\s*[-+]?\d+\s*$/.test(val)) {
		return clampInt64(BigInt(val.trim()))
	} else if (typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val))) {
		num = Number(val)
	} else {
		throw new Error(
			"An int64 ('h') value must be a bigint, a number or a numeric string. Value was: " + describeValue(val)
		)
	}

	if (Number.isFinite(num)) return clampInt64(BigInt(Math.trunc(num)))
	if (Number.isNaN(num)) throw new Error("An int64 ('h') value can't be NaN")
	return num > 0 ? INT64_MAX : INT64_MIN
}

function clampInt64(int: bigint): bigint {
	if (int < INT64_MIN) return INT64_MIN
	if (int > INT64_MAX) return INT64_MAX
	return int
}

/**
 * Bytes to write: binary data as it is, and an array of numbers with each clamped to a byte. Anything else throws, rather
 * than being written as some arbitrary bytes: a string or a plain object (such as a Buffer that went through JSON) isn't
 * binary data.
 */
function clampedBytes(data: unknown, what: string): Uint8Array {
	if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return byteArray(data)
	if (Array.isArray(data) && data.every((val) => typeof val === 'number' && !Number.isNaN(val))) {
		return Uint8Array.from(data as number[], (val) => clampInteger(val, 0, 255, 'A byte'))
	}

	throw new Error(
		`${what} must be a Uint8Array (or Buffer), an ArrayBuffer, another typed array or an array of numbers. Value was: ` +
			describeValue(data)
	)
}

/**
 * Converts a value written as a numeric type ('i', 'f' or 'd') to a number. Numbers (NaN included) and bigints are
 * written as they are, and numeric strings, such as values from a config field, are converted. Anything else throws,
 * rather than being written as NaN or 0.
 */
function toNumber(val: unknown, type: OscArgumentType): number {
	if (typeof val === 'number') return val
	if (typeof val === 'bigint') return Number(val)
	if (typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val))) return Number(val)

	throw new Error(`An '${type}' value must be a number or a numeric string. Value was: ` + describeValue(val))
}

/** Converts a value written as an int32 ('i'). As for the other numeric types, but NaN throws, as it has no int32 value */
function toInt32(val: unknown): number {
	const num = toNumber(val, 'i')
	if (Number.isNaN(num)) throw new Error("An int32 ('i') value can't be NaN")
	return num
}

/**
 * Checks a value written as a character ('c'): a string of exactly one character. Anything else throws, rather than
 * being truncated to its first character, or written as 0 when empty.
 */
function toChar(val: unknown): string {
	if (typeof val === 'string') {
		const codePoint = val.codePointAt(0)
		// A character outside the Basic Multilingual Plane (eg an emoji) is two UTF-16 code units, but one character
		if (codePoint !== undefined && val.length === String.fromCodePoint(codePoint).length) return val
	}

	throw new Error("A 'c' value must be a string of exactly one character. Value was: " + describeValue(val))
}

/** Checks a value written as a colour ('r'): an object with r, g, b and a numbers */
function toColor(val: unknown): OscColor {
	if (typeof val === 'object' && val !== null) {
		const color = val as Record<string, unknown>
		if (['r', 'g', 'b', 'a'].every((key) => typeof color[key] === 'number' && !Number.isNaN(color[key]))) {
			return val as OscColor
		}
	}

	throw new Error(
		"An 'r' value must be an object with r, g and b numbers from 0 to 255, and an a number from 0 to 1. Value was: " +
			describeValue(val)
	)
}

/**
 * Converts a value written as a string type ('s' or 'S') to a string. Numbers, bigints and booleans, such as values
 * from a config field, are converted, as osc did. Anything else throws, rather than being written as eg "undefined".
 */
function toStringValue(val: unknown, type: OscArgumentType): string {
	if (typeof val === 'string') return val
	if (typeof val === 'number' || typeof val === 'bigint' || typeof val === 'boolean') return String(val)

	throw new Error(
		`An '${type}' value must be a string (or a number or boolean, which is converted). Value was: ` + describeValue(val)
	)
}

/** Whether a value is a { type, value } argument (value is optional, for the types that have none) */
function isTypedArgument(arg: unknown): arg is OscMetaArgumentInput {
	return typeof arg === 'object' && arg !== null && typeof (arg as { type?: unknown }).type === 'string'
}

// Unsupported, non-API function.
export function isArray(obj: unknown): obj is unknown[] {
	return Array.isArray(obj)
}

// Unsupported, non-API function.
export function isTypedArrayView(obj: unknown): obj is ArrayBufferView {
	const buffer = (obj as { buffer?: unknown }).buffer
	return !!buffer && buffer instanceof ArrayBuffer
}

// Unsupported, non-API function.
export function isBuffer(obj: unknown): obj is Buffer {
	return obj instanceof Buffer
}

/**
 * Wraps the specified object in a DataView.
 *
 * @param obj the object to wrap in a DataView instance
 * @return the DataView object
 */
// Unsupported, non-API function.
export function dataView(obj: ByteSource, offset?: number, length?: number): DataView {
	if ((obj as ArrayBufferView).buffer) {
		return new DataView((obj as ArrayBufferView).buffer as ArrayBuffer, offset, length)
	}

	if (obj instanceof ArrayBuffer) {
		return new DataView(obj, offset, length)
	}

	return new DataView(new Uint8Array(obj as ArrayLike<number>).buffer, offset, length)
}

/**
 * Takes an ArrayBuffer, TypedArray, DataView, Buffer, or array-like object
 * and returns a Uint8Array view of it.
 *
 * Throws an error if the object isn't suitably array-like.
 *
 * @param obj an array-like or array-wrapping object
 * @returns a typed array of octets
 */
// Unsupported, non-API function.
export function byteArray(obj: ByteSource): Uint8Array {
	if (obj instanceof Uint8Array) {
		return obj
	}

	if (ArrayBuffer.isView(obj)) {
		// Only the part of the buffer that the view covers
		return new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength)
	}

	if (
		!(obj instanceof ArrayBuffer) &&
		(typeof (obj as { length?: unknown }).length === 'undefined' || typeof obj === 'string')
	) {
		throw new Error("Can't wrap a non-array-like object as Uint8Array. Object was: " + describeValue(obj))
	}

	return new Uint8Array(obj)
}

/**
 * Takes an ArrayBuffer, TypedArray, DataView, or array-like object
 * and returns a Node.js Buffer. Only used by the Node.js transports.
 *
 * @param obj an array-like or array-wrapping object
 * @returns a buffer object
 */
// Unsupported, non-API function.
export function nativeBuffer(obj: ByteSource): Buffer {
	return isBuffer(obj) ? obj : Buffer.from(byteArray(obj))
}

// Unsupported, non-API function
export function copyByteArray<T extends Uint8Array | number[]>(
	source: Uint8Array | ArrayLike<number>,
	target: T,
	offset?: number
): T {
	if (isTypedArrayView(source) && isTypedArrayView(target)) {
		target.set(source, offset)
	} else {
		const start = offset === undefined ? 0 : offset
		const len = Math.min(target.length - start, source.length)

		for (let i = 0, j = start; i < len; i++, j++) {
			target[j] = source[i]
		}
	}

	return target
}

/**
 * Reads an OSC-formatted string.
 *
 * @param dv a DataView containing the raw bytes of the OSC string
 * @param offsetState an offsetState object used to store the current offset index
 * @return the JavaScript String that was read
 */
export function readString(dv: DataView, offsetState: OffsetState): string {
	const charCodes: number[] = []
	let idx = offsetState.idx
	let terminated = false

	for (; idx < dv.byteLength; idx++) {
		const charCode = dv.getUint8(idx)
		if (charCode !== 0) {
			charCodes.push(charCode)
		} else {
			idx++
			terminated = true
			break
		}
	}

	// OSC 1.0: an OSC-string is "followed by a null". Without one, the data was cut short.
	if (!terminated) {
		throw new Error(
			'An OSC string has no terminating null; the data ends before it does. String so far was: ' +
				JSON.stringify(textDecoder.decode(new Uint8Array(charCodes)))
		)
	}

	// Round to the nearest 4-byte block.
	idx = (idx + 3) & ~0x03
	offsetState.idx = idx

	return textDecoder.decode(new Uint8Array(charCodes))
}

/**
 * Writes a JavaScript string as an OSC-formatted string.
 *
 * @param str the string to write
 * @return a buffer containing the OSC-formatted string
 */
export function writeString(str: string): Uint8Array {
	// OSC 1.0: an OSC-string is "a sequence of non-null ASCII characters followed by a null". A null inside it would be
	// read as its end, misreading everything after it.
	if (str.includes('\u0000')) {
		throw new Error('An OSC string cannot contain a null character. String was: ' + JSON.stringify(str))
	}

	const encodedStr = textEncoder.encode(str + '\u0000')
	const len = encodedStr.length
	const paddedLen = (len + 3) & ~0x03
	const arr = new Uint8Array(paddedLen)

	// The terminating null and the padding are left as zeroes.
	arr.set(encodedStr.subarray(0, len - 1))

	return arr
}

type DataViewGetter = {
	[K in keyof DataView]: DataView[K] extends (byteOffset: number, littleEndian?: boolean) => number ? K : never
}[keyof DataView]

type DataViewSetter = {
	[K in keyof DataView]: DataView[K] extends (byteOffset: number, value: number, littleEndian?: boolean) => void
		? K
		: never
}[keyof DataView]

// Unsupported, non-API function.
export function readPrimitive(
	dv: DataView,
	readerName: DataViewGetter,
	numBytes: number,
	offsetState: OffsetState
): number {
	const val = dv[readerName](offsetState.idx, false)
	offsetState.idx += numBytes

	return val
}

// Unsupported, non-API function.
export function writePrimitive(
	val: number,
	dv: DataView | undefined,
	writerName: DataViewSetter,
	numBytes: number,
	offset?: number
): Uint8Array {
	offset = offset === undefined ? 0 : offset

	let arr: Uint8Array
	if (!dv) {
		arr = new Uint8Array(numBytes)
		dv = new DataView(arr.buffer)
	} else {
		arr = new Uint8Array(dv.buffer as ArrayBuffer)
	}

	dv[writerName](offset, val, false)

	return arr
}

/**
 * Reads an OSC int32 ("i") value.
 *
 * @param dv a DataView containing the raw bytes
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return the number that was read
 */
export function readInt32(dv: DataView, offsetState: OffsetState): number {
	return readPrimitive(dv, 'getInt32', 4, offsetState)
}

/**
 * Writes an OSC int32 ("i") value.
 *
 * @param val the number to write
 * @param dv a DataView instance to write the number into
 * @param offset an offset into dv
 */
export function writeInt32(val: number, dv?: DataView, offset?: number): Uint8Array {
	return writePrimitive(clampInteger(val, -0x80000000, 0x7fffffff, "An int32 ('i') value"), dv, 'setInt32', 4, offset)
}

/**
 * Reads an OSC int64 ("h") value.
 *
 * @param dv a DataView containing the raw bytes
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return the number that was read
 */
export function readInt64(dv: DataView, offsetState: OffsetState): bigint {
	const val = dv.getBigInt64(offsetState.idx, false)
	offsetState.idx += 8

	return val
}

/**
 * Writes an OSC int64 ("h") value.
 *
 * @param val the number to write; values outside the range of an int64 are clamped, fractions truncated, and NaN throws
 * @param dv a DataView instance to write the number into
 * @param offset an offset into dv
 * @return the written bytes; when writing into dv, its whole buffer, like the other writers
 */
export function writeInt64(val: bigint | number, dv?: DataView, offset?: number): Uint8Array {
	offset = offset === undefined ? 0 : offset

	let arr: Uint8Array
	if (!dv) {
		arr = new Uint8Array(8)
		dv = new DataView(arr.buffer)
	} else {
		arr = new Uint8Array(dv.buffer as ArrayBuffer)
	}

	dv.setBigInt64(offset, toInt64(val), false)

	return arr
}

/**
 * Reads an OSC float32 ("f") value.
 *
 * @param dv a DataView containing the raw bytes
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return the number that was read
 */
export function readFloat32(dv: DataView, offsetState: OffsetState): number {
	return readPrimitive(dv, 'getFloat32', 4, offsetState)
}

/**
 * Writes an OSC float32 ("f") value.
 *
 * @param val the number to write
 * @param dv a DataView instance to write the number into
 * @param offset an offset into dv
 */
export function writeFloat32(val: number, dv?: DataView, offset?: number): Uint8Array {
	return writePrimitive(val, dv, 'setFloat32', 4, offset)
}

/**
 * Reads an OSC float64 ("d") value.
 *
 * @param dv a DataView containing the raw bytes
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return the number that was read
 */
export function readFloat64(dv: DataView, offsetState: OffsetState): number {
	return readPrimitive(dv, 'getFloat64', 8, offsetState)
}

/**
 * Writes an OSC float64 ("d") value.
 *
 * @param val the number to write
 * @param dv a DataView instance to write the number into
 * @param offset an offset into dv
 */
export function writeFloat64(val: number, dv?: DataView, offset?: number): Uint8Array {
	return writePrimitive(val, dv, 'setFloat64', 8, offset)
}

/**
 * Reads an OSC 32-bit ASCII character ("c") value.
 *
 * @param dv a DataView containing the raw bytes
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return a string containing the read character
 */
export function readChar32(dv: DataView, offsetState: OffsetState): string {
	const charCode: number = readPrimitive(dv, 'getUint32', 4, offsetState)
	// Read the character as a code point (UTF-32), so one outside the Basic Multilingual Plane survives; a value that
	// isn't a code point at all is read as the replacement character
	return charCode <= 0x10ffff ? String.fromCodePoint(charCode) : '\ufffd'
}

/**
 * Writes an OSC 32-bit ASCII character ("c") value.
 *
 * @param str the character to write, as a string of exactly one character (anything else throws). It is written as its
 * code point, so a character outside the Basic Multilingual Plane, such as an emoji, is written whole.
 * @param dv a DataView instance to write the character into
 * @param offset an offset into dv
 */
export function writeChar32(str: string, dv?: DataView, offset?: number): Uint8Array {
	const codePoint = toChar(str).codePointAt(0) as number
	return writePrimitive(codePoint, dv, 'setUint32', 4, offset)
}

/**
 * Reads an OSC blob ("b") (i.e. a Uint8Array).
 *
 * @param dv a DataView instance to read from
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return the data that was read, as a view onto dv's buffer
 */
export function readBlob(dv: DataView, offsetState: OffsetState): Uint8Array {
	const len = readInt32(dv, offsetState)
	const paddedLen = (len + 3) & ~0x03
	const blob = new Uint8Array(dv.buffer, dv.byteOffset + offsetState.idx, len)

	offsetState.idx += paddedLen

	return blob
}

/**
 * Writes a raw collection of bytes as an OSC blob.
 *
 * @param data a collection of octets: binary data, or an array of numbers (anything else throws)
 * @return a buffer containing the OSC-formatted blob
 */
export function writeBlob(data: OscBinaryInput): Uint8Array {
	const bytes = clampedBytes(data, "A blob ('b') value")

	const len = bytes.byteLength
	const paddedLen = (len + 3) & ~0x03
	const offset = 4 // Extra 4 bytes is for the size.
	const blobLen = paddedLen + offset
	const arr = new Uint8Array(blobLen)
	const dv = new DataView(arr.buffer)

	// Write the size.
	writeInt32(len, dv)

	// Since we're writing to a real ArrayBuffer,
	// we don't need to pad the remaining bytes.
	arr.set(bytes, offset)

	return arr
}

/**
 * Reads an OSC 4-byte MIDI message.
 *
 * @param dv the DataView instance to read from
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return an array containing (in order) the port ID, status, data1 and data1 bytes
 */
export function readMIDIBytes(dv: DataView, offsetState: OffsetState): Uint8Array {
	const midi = new Uint8Array(dv.buffer, dv.byteOffset + offsetState.idx, 4)
	offsetState.idx += 4

	return midi
}

/**
 * Writes an OSC 4-byte MIDI message.
 *
 * @param bytes the port ID, status, data1 and data2 bytes: exactly 4 of them (any other number throws)
 * @return the written message
 */
export function writeMIDIBytes(bytes: OscBinaryInput): Uint8Array {
	const midi = clampedBytes(bytes, "A MIDI ('m') value")
	if (midi.byteLength !== 4) {
		throw new Error(
			"A MIDI ('m') value must be exactly 4 bytes: port id, status, data 1 and data 2. Value was: " +
				describeValue(Array.from(midi))
		)
	}

	return Uint8Array.from(midi)
}

/**
 * Reads an OSC RGBA colour value.
 *
 * @param dv the DataView instance to read from
 * @param offsetState an offsetState object used to store the current offset index into dv
 * @return a colour object containing r, g, b, and a properties
 */
export function readColor(dv: DataView, offsetState: OffsetState): OscColor {
	const bytes = new Uint8Array(dv.buffer, dv.byteOffset + offsetState.idx, 4)
	const alpha = bytes[3] / 255

	offsetState.idx += 4

	return {
		r: bytes[0],
		g: bytes[1],
		b: bytes[2],
		a: alpha,
	}
}

/**
 * Writes an OSC RGBA colour value.
 *
 * @param color a colour object containing r, g, b, and a numbers (anything else, or NaN, throws)
 * @return a byte array containing the written color
 */
export function writeColor(color: OscColor): Uint8Array {
	const { r, g, b, a } = toColor(color)
	const channel = (val: number) => clampInteger(Math.round(val), 0, 255, 'A colour channel')
	return new Uint8Array([channel(r), channel(g), channel(b), channel(a * 255)])
}

/**
 * Reads an OSC true ("T") value by directly returning the JavaScript Boolean "true".
 */
export function readTrue(): true {
	return true
}

/**
 * Reads an OSC false ("F") value by directly returning the JavaScript Boolean "false".
 */
export function readFalse(): false {
	return false
}

/**
 * Reads an OSC nil ("N") value by directly returning the JavaScript "null" value.
 */
export function readNull(): null {
	return null
}

/**
 * Reads an OSC impulse/bang/infinitum ("I") value by directly returning 1.0.
 */
export function readImpulse(): number {
	return 1.0
}

/**
 * Reads an OSC time tag ("t").
 *
 * @param dv the DataView instance to read from
 * @param offsetState an offset state object containing the current index into dv
 * @return a time tag object containing both the raw NTP as well as the converted native (i.e. JS/UNIX) time
 */
export function readTimeTag(dv: DataView, offsetState: OffsetState): OscReadTimeTag {
	const secs1900 = readPrimitive(dv, 'getUint32', 4, offsetState)
	const frac = readPrimitive(dv, 'getUint32', 4, offsetState)
	const native = secs1900 === 0 && frac === 1 ? Date.now() : ntpToJSTime(secs1900, frac)

	return {
		raw: [secs1900, frac],
		native: native,
	}
}

/**
 * Writes an OSC time tag ("t").
 *
 * Takes, as its argument, a time tag object containing either a "raw" or "native property."
 * The raw timestamp must conform to the NTP standard representation, consisting of two unsigned int32
 * values. The first represents the number of seconds since January 1, 1900; the second, fractions of a second.
 * "Native" JavaScript timestamps are specified as a Number representing milliseconds since January 1, 1970.
 *
 * @param timeTag time tag object containing either a native JS timestamp (in ms) or a NTP timestamp pair
 * @return raw bytes for the written time tag
 */
export function writeTimeTag(timeTag: OscTimeTag): Uint8Array {
	const tag = timeTag as Partial<OscTimeTag> | null | undefined
	if (typeof tag !== 'object' || tag === null || !(Array.isArray(tag.raw) || typeof tag.native === 'number')) {
		throw new Error(
			'A time tag must be an object with a raw [seconds, fractions] array or a native timestamp. Time tag was: ' +
				describeValue(timeTag)
		)
	}

	const raw = tag.raw ? tag.raw : jsToNTPTime(tag.native as number)
	const arr = new Uint8Array(8) // Two Unit32s.
	const dv = new DataView(arr.buffer)

	// Both halves are unsigned
	dv.setUint32(0, clampInteger(raw[0], 0, 0xffffffff, 'A time tag'), false)
	dv.setUint32(4, clampInteger(raw[1], 0, 0xffffffff, 'A time tag'), false)

	return arr
}

/**
 * Produces a time tag containing a raw NTP timestamp
 * relative to now by the specified number of seconds.
 *
 * @param secs the number of seconds relative to now (i.e. + for the future, - for the past)
 * @param now the number of milliseconds since epoch to use as the current time. Defaults to Date.now()
 * @return the time tag
 */
export function createOscTimeTag(secs?: number, now?: number): { raw: [number, number] } {
	secs = secs ?? 0
	now = now ?? Date.now()

	const nowSecs = now / 1000
	const nowWhole = Math.floor(nowSecs)
	const nowFracs = nowSecs - nowWhole
	let secsWhole = Math.floor(secs)
	const secsFracs = secs - secsWhole
	let fracs = nowFracs + secsFracs

	if (fracs >= 1) {
		const fracsWhole = Math.floor(fracs)
		const fracsFracs = fracs - fracsWhole

		secsWhole += fracsWhole
		fracs = fracsFracs
	}

	return {
		raw: toNTPTime(nowWhole + secsWhole, fracs),
	}
}

/**
 * Converts whole seconds since 1970 and a fraction of a second to NTP time. Rounding the fraction to units of 2^-32
 * seconds can round it up to a whole second, which is carried, as the fraction field would otherwise overflow to 0.
 */
function toNTPTime(secs1970: number, fraction: number): [number, number] {
	let ntpSecs = secs1970 + SECS_70YRS
	let ntpFracs = Math.round(TWO_32 * fraction)

	if (ntpFracs >= TWO_32) {
		ntpSecs += 1
		ntpFracs -= TWO_32
	}

	return [ntpSecs, ntpFracs]
}

/**
 * Converts OSC's standard time tag representation (which is the NTP format)
 * into the JavaScript/UNIX format in milliseconds.
 *
 * @param secs1900 the number of seconds since 1900
 * @param frac the number of fractions of a second (between 0 and 2^32)
 * @return a JavaScript-compatible timestamp in milliseconds
 */
export function ntpToJSTime(secs1900: number, frac: number): number {
	const secs1970 = secs1900 - SECS_70YRS
	const decimals = frac / TWO_32
	return (secs1970 + decimals) * 1000
}

export function jsToNTPTime(jsTime: number): [number, number] {
	const secs = jsTime / 1000
	const secsWhole = Math.floor(secs)

	return toNTPTime(secsWhole, secs - secsWhole)
}

export interface ArgumentTypeSpec {
	reader: (dv: DataView, offsetState: OffsetState) => unknown
	writer?: (value: never) => Uint8Array
}

// Unsupported, non-API.
export const argumentTypes: Record<OscArgumentType, ArgumentTypeSpec> = {
	i: { reader: readInt32, writer: (val: unknown) => writeInt32(toInt32(val)) },
	h: { reader: readInt64, writer: writeInt64 },
	f: { reader: readFloat32, writer: (val: unknown) => writeFloat32(toNumber(val, 'f')) },
	s: { reader: readString, writer: (val: unknown) => writeString(toStringValue(val, 's')) },
	S: { reader: readString, writer: (val: unknown) => writeString(toStringValue(val, 'S')) },
	b: { reader: readBlob, writer: writeBlob },
	t: { reader: readTimeTag, writer: writeTimeTag },
	T: { reader: readTrue },
	F: { reader: readFalse },
	N: { reader: readNull },
	I: { reader: readImpulse },
	d: { reader: readFloat64, writer: (val: unknown) => writeFloat64(toNumber(val, 'd')) },
	c: { reader: readChar32, writer: writeChar32 },
	r: { reader: readColor, writer: writeColor },
	m: { reader: readMIDIBytes, writer: writeMIDIBytes },
	// [] are special cased within read/writeArguments()
}

/**
 * Reads the argument portion of an OSC message. Each argument is read with its type, as a `{ type, value }` object.
 *
 * @param dv a DataView instance to read from
 * @param offsetState the offsetState object that stores the current offset into dv
 * @return an array of the OSC arguments that were read
 */
export function readArguments(dv: DataView, offsetState: OffsetState): OscArgument[] {
	const typeTagString = readString(dv, offsetState)
	if (typeTagString.indexOf(',') !== 0) {
		// Despite what the OSC 1.0 spec says,
		// it just doesn't make sense to handle messages without type tags.
		// scsynth appears to read such messages as if they have a single
		// Uint8 argument. sclang throws an error if the type tag is omitted.
		throw new Error(
			'A malformed type tag string was found while reading ' +
				'the arguments of an OSC message. String was: ' +
				typeTagString
		)
	}

	const argTypes = typeTagString.substring(1).split('')
	const args: OscArgument[] = []

	readArgumentsIntoArray(args, argTypes, typeTagString, dv, offsetState)

	return args
}

// Unsupported, non-API function.
export function readArgument(
	argType: string,
	typeTagString: string,
	dv: DataView,
	offsetState: OffsetState
): OscMetaArgument {
	const typeSpec = Object.hasOwn(argumentTypes, argType) ? argumentTypes[argType as OscArgumentType] : undefined
	if (!typeSpec) {
		throw new Error("'" + argType + "' is not a valid OSC type tag. Type tag string was: " + typeTagString)
	}

	return {
		type: argType,
		value: typeSpec.reader(dv, offsetState),
	} as OscMetaArgument
}

/** The index of the ']' that closes an array whose '[' came just before these type tags, or -1 if there isn't one */
function findArrayClose(argTypes: string[]): number {
	let depth = 0
	for (let i = 0; i < argTypes.length; i++) {
		if (argTypes[i] === '[') {
			depth++
		} else if (argTypes[i] === ']') {
			if (depth === 0) return i
			depth--
		}
	}
	return -1
}

// Unsupported, non-API function.
export function readArgumentsIntoArray(
	arr: OscArgument[],
	argTypes: string[],
	typeTagString: string,
	dv: DataView,
	offsetState: OffsetState
): OscArgument[] {
	let i = 0

	while (i < argTypes.length) {
		const argType = argTypes[i]
		let arg: OscArgument

		if (argType === '[') {
			const fromArrayOpen = argTypes.slice(i + 1)
			const endArrayIdx = findArrayClose(fromArrayOpen)

			if (endArrayIdx < 0) {
				throw new Error(
					"Invalid argument type tag: an open array type tag ('[') was found " +
						"without a matching close array tag ('[]'). Type tag was: " +
						typeTagString
				)
			}

			const typesInArray = fromArrayOpen.slice(0, endArrayIdx)
			arg = readArgumentsIntoArray([], typesInArray, typeTagString, dv, offsetState)
			i += endArrayIdx + 2
		} else {
			arg = readArgument(argType, typeTagString, dv, offsetState)
			i++
		}

		arr.push(arg)
	}

	return arr
}

/**
 * Writes the specified arguments.
 *
 * @param args an array of arguments
 * @param options options for writing
 * @return a buffer containing the OSC-formatted argument type tag and values
 */
export function writeArguments(args: OscArgumentInput | OscArgumentInput[], options: OscOptions): Uint8Array {
	const argCollection = collectArguments(args, options)
	return joinParts(argCollection)
}

// Unsupported, non-API function.
export function joinParts(dataCollection: DataCollection): Uint8Array {
	const buf = new Uint8Array(dataCollection.byteLength)
	const parts = dataCollection.parts
	let offset = 0

	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]
		copyByteArray(part, buf, offset)
		offset += part.length
	}

	return buf
}

// Unsupported, non-API function.
export function addDataPart(dataPart: Uint8Array, dataCollection: DataCollection): void {
	dataCollection.parts.push(dataPart)
	dataCollection.byteLength += dataPart.length
}

export function writeArrayArguments(args: OscArgumentInput[], dataCollection: DataCollection): string {
	let typeTag = '['

	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		typeTag += writeArgument(arg, dataCollection)
	}

	typeTag += ']'

	return typeTag
}

/**
 * Writes a typed argument (or array of them) into the collection, returning its type tag.
 */
export function writeArgument(arg: OscArgumentInput, dataCollection: DataCollection): string {
	if (isArray(arg)) {
		return writeArrayArguments(arg, dataCollection)
	}

	if (!isTypedArgument(arg)) {
		throw new Error(
			'An argument has no OSC type. With the strictTypes option set, every argument must be a { type, value } ' +
				'object. Argument was: ' +
				describeValue(arg)
		)
	}

	const type = arg.type
	if (!Object.hasOwn(argumentTypes, type)) {
		throw new Error("'" + type + "' is not a valid OSC type tag. Argument was: " + describeValue(arg))
	}

	const writer = argumentTypes[type].writer

	if (writer) {
		const data = writer(arg.value as never)
		addDataPart(data, dataCollection)
	} else {
		// Type-only arguments (eg T, F, N, I) have no data to write.
	}

	return type
}

// Unsupported, non-API function.
export function collectArguments(
	args: OscArgumentInput | OscArgumentInput[] | undefined,
	options: OscOptions,
	dataCollection?: DataCollection
): DataCollection {
	let argList: OscArgumentInput[] = isArray(args) ? args : typeof args === 'undefined' ? [] : [args]

	dataCollection = dataCollection || {
		byteLength: 0,
		parts: [],
	}

	if (!options.strictTypes) {
		argList = annotateArguments(argList)
	}

	let typeTagString = ','
	const currPartIdx = dataCollection.parts.length

	for (let i = 0; i < argList.length; i++) {
		const arg = argList[i]
		typeTagString += writeArgument(arg, dataCollection)
	}

	const typeData = writeString(typeTagString)
	dataCollection.byteLength += typeData.byteLength
	dataCollection.parts.splice(currPartIdx, 0, typeData)

	return dataCollection
}

/**
 * Reads an OSC message.
 *
 * @param data an array of bytes to read from
 * @param options read options (only lenientAddresses applies to reading)
 * @param offsetState an offsetState object that stores the current offset into dv
 * @return the OSC message, formatted as a JavaScript object containing "address" and "args" properties
 */
export function readOscMessage(data: ByteSource, options?: OscOptions, offsetState?: OffsetState): OscMessage {
	const dv = dataView(data, (data as ArrayBufferView).byteOffset, (data as ArrayBufferView).byteLength)
	offsetState = offsetState || {
		idx: 0,
	}

	const address = readString(dv, offsetState)
	return readMessageContents(address, dv, offsetState, dv.byteLength, options)
}

// Unsupported, non-API function.
export function readMessageContents(
	address: string,
	dv: DataView,
	offsetState: OffsetState,
	len: number,
	options?: OscOptions
): OscMessage {
	if (!isValidAddress(address, options)) {
		throw new Error('A malformed OSC address was found while reading ' + 'an OSC message. String was: ' + address)
	}

	// OSC 1.0: "some older implementations of OSC may omit the OSC Type Tag string. Until all such implementations are
	// updated, OSC implementations should be robust in the case of a missing OSC Type Tag String". A message that ends
	// after its address, or is followed straight away by another packet (an address or bundle, in a stream with no
	// framing), has no arguments; one with other data but no type tags can't be read, and readArguments throws.
	const next = offsetState.idx < len ? dv.getUint8(offsetState.idx) : undefined
	const args = next === undefined || next === 0x2f || next === 0x23 ? [] : readArguments(dv, offsetState)

	return {
		address: address,
		args: args,
	}
}

// Unsupported, non-API function.
export function collectMessageParts(
	msg: OscMessageInput,
	options: OscOptions,
	dataCollection?: DataCollection
): DataCollection {
	dataCollection = dataCollection || {
		byteLength: 0,
		parts: [],
	}

	addDataPart(writeString(msg.address), dataCollection)
	return collectArguments(msg.args, options, dataCollection)
}

/**
 * Writes an OSC message.
 *
 * @param msg a message object containing "address" and "args" properties
 * @param options write options
 * @return an array of bytes containing the OSC message
 */
export function writeOscMessage(msg: OscMessageInput, options?: OscOptions): Uint8Array {
	options = options || defaults

	if (!isValidMessage(msg, options)) {
		throw invalidAddressError(msg)
	}

	const msgCollection = collectMessageParts(msg, options)
	return joinParts(msgCollection)
}

function invalidAddressError(msg: unknown): Error {
	return new Error(
		"An OSC message must contain a valid address, a string starting with '/' (or with the lenientAddresses option, " +
			"any other string that doesn't start with '#'). Message was: " +
			describeValue(msg)
	)
}

export function isValidMessage(msg: unknown, options?: OscOptions): msg is OscMessageInput {
	return typeof msg === 'object' && msg !== null && isValidAddress((msg as { address?: unknown }).address, options)
}

/**
 * Whether a value is an OSC address: a string starting with '/', or with the lenientAddresses option, any other
 * non-empty string that doesn't start with '#' (which marks a bundle).
 */
export function isValidAddress(address: unknown, options?: OscOptions): address is string {
	if (typeof address !== 'string') return false
	if (address[0] === '/') return true
	return !!options?.lenientAddresses && address !== '' && address[0] !== '#'
}

// Unsupported, non-API function.
export function collectBundlePackets(
	bundle: OscBundleInput,
	options: OscOptions,
	dataCollection?: DataCollection
): DataCollection {
	dataCollection = dataCollection || {
		byteLength: 0,
		parts: [],
	}

	addDataPart(writeString('#bundle'), dataCollection)
	addDataPart(writeTimeTag(bundle.timeTag), dataCollection)

	for (let i = 0; i < bundle.packets.length; i++) {
		const packetCollection = collectPacketParts(bundle.packets[i], options)

		dataCollection.byteLength += packetCollection.byteLength
		addDataPart(writeInt32(packetCollection.byteLength), dataCollection)
		dataCollection.parts = dataCollection.parts.concat(packetCollection.parts)
	}

	return dataCollection
}

/**
 * Writes an OSC bundle.
 *
 * @param bundle a bundle object containing "timeTag" and "packets" properties
 * @param options write options
 * @return an array of bytes containing the message
 */
export function writeOscBundle(bundle: OscBundleInput, options?: OscOptions): Uint8Array {
	if (!isValidBundle(bundle)) {
		throw new Error(
			"An OSC bundle must contain 'timeTag' and 'packets' (an array) properties. Bundle was: " + describeValue(bundle)
		)
	}

	options = options || defaults
	const bundleCollection = collectBundlePackets(bundle, options)

	return joinParts(bundleCollection)
}

export function isValidBundle(bundle: unknown): bundle is OscBundleInput {
	return (
		typeof bundle === 'object' &&
		bundle !== null &&
		(bundle as Partial<OscBundleInput>).timeTag !== undefined &&
		Array.isArray((bundle as Partial<OscBundleInput>).packets)
	)
}

// Unsupported, non-API function.
export function readBundleContents(
	dv: DataView,
	offsetState: OffsetState,
	len: number,
	options?: OscOptions
): OscBundle {
	const timeTag = readTimeTag(dv, offsetState)
	const packets: OscPacket[] = []

	while (offsetState.idx < len) {
		const packetSize = readInt32(dv, offsetState)
		const packetLen = offsetState.idx + packetSize
		if (packetSize < 0 || packetLen > len) {
			throw new Error(
				`A bundle element's size (${packetSize} bytes) runs past the end of its bundle, at offset ${offsetState.idx}`
			)
		}

		const packet = readOscPacket(dv, options, offsetState, packetLen)
		if (offsetState.idx > packetLen) {
			throw new Error(`A bundle element's contents run past its size (${packetSize} bytes)`)
		}

		// The element's size says where the next one starts, whatever its contents left unread
		offsetState.idx = packetLen
		packets.push(packet)
	}

	return {
		timeTag: timeTag,
		packets: packets,
	}
}

/**
 * Reads an OSC packet, which may consist of either a bundle or a message.
 *
 * Bytes left over after a message are ignored, as some devices pad their datagrams with junk. To learn where a packet
 * ends, such as to read several packets back to back, use readOscPacketWithLength.
 *
 * @param data an array of bytes to read from
 * @param options read options (only lenientAddresses applies to reading)
 * @param offsetState an offsetState object that stores the current offset into data
 * @param len the offset in data to read up to, for a bundle
 * @return a bundle or message object
 */
export function readOscPacket(
	data: ByteSource,
	options?: OscOptions,
	offsetState?: OffsetState,
	len?: number
): OscPacket {
	return readPacketAt(data, options, offsetState ?? { idx: 0 }, len)
}

/**
 * Reads an OSC packet from the start of some data, which may continue with more data (such as another packet), and
 * returns it with the number of bytes it took up. A message ends after its last argument. A bundle has no size of its
 * own, so it takes up all of the data.
 *
 * @param data an array of bytes to read from
 * @param options read options (only lenientAddresses applies to reading)
 * @return the packet, and the number of bytes it took up
 */
export function readOscPacketWithLength(
	data: ByteSource,
	options?: OscOptions
): { packet: OscPacket; byteLength: number } {
	const offsetState = { idx: 0 }
	const packet = readPacketAt(data, options, offsetState)
	return { packet, byteLength: offsetState.idx }
}

function readPacketAt(data: ByteSource, options: OscOptions | undefined, offsetState: OffsetState, len?: number) {
	const dv = dataView(data, (data as ArrayBufferView).byteOffset, (data as ArrayBufferView).byteLength)

	len = len === undefined ? dv.byteLength : len

	const header = readString(dv, offsetState)

	if (header === '#bundle') {
		return readBundleContents(dv, offsetState, len, options)
	} else if (isValidAddress(header, options)) {
		return readMessageContents(header, dv, offsetState, len, options)
	} else {
		throw new Error(
			"The header of an OSC packet didn't contain an OSC address or a #bundle string." + ' Header was: ' + header
		)
	}
}

/**
 * Writes an OSC packet, which may consist of either of a bundle or a message.
 *
 * @param packet a bundle or message object
 * @param options write options
 * @return an array of bytes containing the message
 */
export function writeOscPacket(packet: OscPacketInput, options?: OscOptions): Uint8Array {
	return joinParts(collectPacketParts(packet, options || defaults))
}

/** Collects the parts of a message or bundle, throwing if it is neither */
function collectPacketParts(packet: OscPacketInput, options: OscOptions): DataCollection {
	const isObject = typeof packet === 'object' && packet !== null

	// Something with an address is meant to be a message, so a bad address is reported as such
	if (isObject && (packet as { address?: unknown }).address !== undefined) {
		if (!isValidMessage(packet, options)) throw invalidAddressError(packet)
		return collectMessageParts(packet, options)
	}

	if (isValidBundle(packet)) {
		return collectBundlePackets(packet, options)
	}

	throw new Error(
		'The specified packet was not recognized as a valid OSC message or bundle. Packet was: ' + describeValue(packet)
	)
}

// Unsupported, non-API function.
export function inferTypeForArgument(arg: unknown): OscArgumentType {
	const type = typeof arg

	switch (type) {
		case 'boolean':
			return arg ? 'T' : 'F'
		case 'string':
			return 's'
		case 'number':
			// An integer is an int32, as most devices expect, and as other OSC libraries send it; any other number
			// (a fraction, or an integer too large for an int32) is a float32
			return Number.isInteger(arg) && (arg as number) >= -0x80000000 && (arg as number) <= 0x7fffffff ? 'i' : 'f'
		case 'bigint':
			return 'h'
		case 'undefined':
			return 'N'
		case 'object':
			if (arg === null) {
				return 'N'
			} else if (arg instanceof Uint8Array || arg instanceof ArrayBuffer) {
				return 'b'
			}
			break
	}

	throw new Error("Can't infer OSC argument type for value: " + describeValue(arg))
}

/**
 * Wraps each argument with an inferred type, keeping those already typed.
 */
// Unsupported, non-API function.
export function annotateArguments(args: OscArgumentInput[]): OscArgumentInput[] {
	const annotated: OscArgumentInput[] = []

	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		let msgArg: OscArgumentInput

		if (isTypedArgument(arg)) {
			// We've got an explicitly typed argument.
			msgArg = arg
		} else if (isArray(arg)) {
			// We've got an array of arguments,
			// so they each need to be inferred and expanded.
			msgArg = annotateArguments(arg)
		} else {
			const oscType = inferTypeForArgument(arg)
			msgArg = {
				type: oscType,
				value: arg,
			} as OscMetaArgumentInput
		}

		annotated.push(msgArg)
	}

	return annotated
}

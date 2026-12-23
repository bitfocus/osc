import { afterEach, describe, expect, test, vi } from 'vitest'
import type { OscMetaArgument, OscReadTimeTag } from '../src/index.js'
import {
	dv,
	float32,
	float64,
	int32,
	numbersToDataView,
	osc,
	oscString,
	stringToDataView,
	toArray,
	untypedOsc,
} from './helpers.js'

afterEach(() => {
	vi.useRealTimers()
})

describe('Strings', () => {
	const specs = [
		{ name: 'four character (eight byte) string', padded: 'data\u0000\u0000\u0000\u0000', raw: 'data' },
		{ name: 'three character (four byte) string', padded: 'OSC\u0000', raw: 'OSC' },
		{ name: 'empty string', padded: '\u0000\u0000\u0000\u0000', raw: '' },
		{ name: 'five character string', padded: 'hello\u0000\u0000\u0000', raw: 'hello' },
	]

	test.each(specs)('readString $name', ({ padded, raw }) => {
		const offsetState = { idx: 0 }
		expect(osc.readString(stringToDataView(padded), offsetState)).toBe(raw)
		expect(offsetState.idx).toBe(padded.length)
	})

	test.each(specs)('writeString $name', ({ padded, raw }) => {
		const actual = osc.writeString(raw)
		expect(actual).toBeInstanceOf(Uint8Array)
		expect(toArray(actual)).toEqual(toArray(stringToDataView(padded)))
	})

	test('writeString throws for a string containing a null character', () => {
		expect(() => osc.writeString('a\u0000b')).toThrow(
			'An OSC string cannot contain a null character. String was: "a\\u0000b"'
		)
		expect(() => osc.writeOscMessage({ address: '/a\u0000b' })).toThrow('An OSC string cannot contain a null character')
		expect(() => osc.writeOscMessage({ address: '/a', args: ['x\u0000y'] })).toThrow(
			'An OSC string cannot contain a null character'
		)
	})

	test('readString starts from the given offset', () => {
		const offsetState = { idx: 4 }
		expect(osc.readString(stringToDataView('abc\u0000def\u0000'), offsetState)).toBe('def')
		expect(offsetState.idx).toBe(8)
	})

	test('readString throws for an unterminated string', () => {
		expect(() => osc.readString(stringToDataView('abcde'), { idx: 0 })).toThrow(
			'An OSC string has no terminating null; the data ends before it does. String so far was: "abcde"'
		)
		expect(() => osc.readString(stringToDataView(''), { idx: 0 })).toThrow('no terminating null')
	})

	test('readString of a string whose padding is cut short rounds the offset up', () => {
		const offsetState = { idx: 0 }
		expect(osc.readString(stringToDataView('abcde\u0000'), offsetState)).toBe('abcde')
		expect(offsetState.idx).toBe(8)
	})

	test('readString very long string', () => {
		const expected = 'A'.repeat(400000)
		expect(osc.readString(stringToDataView(expected + '\u0000'), { idx: 0 })).toBe(expected)
	})

	test('strings are encoded and decoded as utf-8', () => {
		const str = 'é€😀'
		const written = osc.writeString(str)
		expect(toArray(written)).toEqual(oscString(str))
		expect(osc.readString(new DataView(written.buffer), { idx: 0 })).toBe(str)
	})

	test('gh-40: stringified ASCII-only object as string argument', () => {
		const objectArg = { name: 'Hugo', color: 'White with tabby spots', age: 8 }
		const msg = { address: '/thecat', args: JSON.stringify(objectArg) }
		const decoded = osc.readOscMessage(osc.writeOscMessage(msg))
		expect(decoded).toEqual({ address: '/thecat', args: [{ type: 's', value: msg.args }] })
		expect(JSON.parse((decoded.args[0] as OscMetaArgument).value as string)).toEqual(objectArg)
	})

	test('gh-40: stringified extended character object as string argument', () => {
		const objectArg = { oneProperty: 'Murdock’s Fougere', anotherProperty: 'a gentleman’s look' }
		const msg = { address: '/thecat', args: encodeURIComponent(JSON.stringify(objectArg)) }
		const decoded = osc.readOscMessage(osc.writeOscMessage(msg))
		expect(decoded).toEqual({ address: '/thecat', args: [{ type: 's', value: msg.args }] })
		expect(JSON.parse(decodeURIComponent((decoded.args[0] as OscMetaArgument).value as string))).toEqual(objectArg)
	})

	test('utf-8 address and string argument round trip', () => {
		expect(osc.readOscMessage(osc.writeOscMessage({ address: '/éé', args: [] }))).toEqual({ address: '/éé', args: [] })
		expect(osc.readOscMessage(osc.writeOscMessage({ address: '/test', args: 'éé' }))).toEqual({
			address: '/test',
			args: [{ type: 's', value: 'éé' }],
		})
	})
})

describe('Primitive helpers', () => {
	test('readPrimitive reads with the named DataView getter and advances the offset', () => {
		const offsetState = { idx: 2 }
		expect(osc.readPrimitive(dv([0, 0, 1, 2]), 'getUint16', 2, offsetState)).toBe(0x0102)
		expect(offsetState.idx).toBe(4)
	})

	test('writePrimitive without a DataView allocates one of the given width', () => {
		expect(toArray(osc.writePrimitive(0x0102, undefined, 'setUint16', 2))).toEqual([1, 2])
	})

	test('writePrimitive into a DataView returns the whole underlying buffer', () => {
		const view = new DataView(new ArrayBuffer(6))
		const actual = osc.writePrimitive(0x0102, view, 'setUint16', 2, 2)
		expect(toArray(actual)).toEqual([0, 0, 1, 2, 0, 0])
	})

	test('writePrimitive into a DataView defaults to offset 0', () => {
		const view = new DataView(new ArrayBuffer(2))
		expect(toArray(osc.writePrimitive(0x0102, view, 'setUint16', 2))).toEqual([1, 2])
	})
})

describe('Numbers', () => {
	const ints = new Int32Array([1, -1, 2000000, -600])
	test.each([
		{ offset: 0, expected: 1 },
		{ offset: 4, expected: -1 },
		{ offset: 8, expected: 2000000 },
		{ offset: 12, expected: -600 },
	])('readInt32 at offset $offset', ({ offset, expected }) => {
		const offsetState = { idx: offset }
		expect(osc.readInt32(numbersToDataView(ints, 'int32', 4), offsetState)).toBe(expected)
		expect(offsetState.idx).toBe(offset + 4)
	})

	const floats = new Float32Array([42.42, 0.00001, 10000000000, 27])
	test.each([
		{ offset: 0, expected: 42.42 },
		{ offset: 4, expected: 0.00001 },
		{ offset: 12, expected: 27 },
	])('readFloat32 at offset $offset', ({ offset, expected }) => {
		const offsetState = { idx: offset }
		expect(osc.readFloat32(numbersToDataView(floats, 'float32', 4), offsetState)).toBeCloseTo(expected, 5)
		expect(offsetState.idx).toBe(offset + 4)
	})

	test.each([
		{ writer: 'writeInt32', name: 'simple value', val: 32, expected: [0, 0, 0, 32] },
		{ writer: 'writeInt32', name: 'negative value', val: -1, expected: [255, 255, 255, 255] },
		{ writer: 'writeInt32', name: 'max value', val: 0x7fffffff, expected: [127, 255, 255, 255] },
		{ writer: 'writeInt32', name: 'with offset', val: -1, offset: 4, expected: [0, 0, 0, 0, 255, 255, 255, 255] },
		{ writer: 'writeFloat32', name: 'simple value', val: 42.42, expected: [66, 41, 174, 20] },
		{ writer: 'writeFloat32', name: 'negative value', val: -3.14159, expected: [192, 73, 15, 208] },
		{
			writer: 'writeFloat32',
			name: 'with offset',
			val: 1,
			offset: 12,
			expected: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 63, 128, 0, 0, 0, 0, 0, 0],
		},
		{ writer: 'writeFloat64', name: 'simple value', val: 2.1, expected: float64(2.1) },
		{ writer: 'writeFloat64', name: 'with offset', val: -0.5, offset: 4, expected: [0, 0, 0, 0, ...float64(-0.5)] },
	])('$writer $name', ({ writer, val, offset, expected }) => {
		const view = new DataView(new ArrayBuffer(expected.length))
		expect(toArray(untypedOsc[writer](val, view, offset))).toEqual(expected)
	})

	test('writeInt32 / writeFloat32 / writeFloat64 without a DataView', () => {
		expect(toArray(osc.writeInt32(1000))).toEqual(int32(1000))
		expect(toArray(osc.writeFloat32(440))).toEqual(float32(440))
		expect(toArray(osc.writeFloat64(Math.PI))).toEqual(float64(Math.PI))
	})

	test('writeInt32 clamps values outside the int32 range, rather than wrapping', () => {
		expect(toArray(osc.writeInt32(2 ** 31))).toEqual([127, 255, 255, 255])
		expect(toArray(osc.writeInt32(-(2 ** 31) - 1))).toEqual([128, 0, 0, 0])
		expect(toArray(osc.writeInt32(Infinity))).toEqual([127, 255, 255, 255])
	})

	test('writeInt32 truncates fractions, and throws for NaN', () => {
		expect(toArray(osc.writeInt32(-1.9))).toEqual([255, 255, 255, 255])
		expect(() => osc.writeInt32(NaN)).toThrow("An int32 ('i') value can't be NaN")
	})

	test('readFloat64', () => {
		const offsetState = { idx: 0 }
		expect(osc.readFloat64(dv(float64(2.1)), offsetState)).toBe(2.1)
		expect(offsetState.idx).toBe(8)
	})

	describe('int64', () => {
		test('readInt64 returns a signed bigint', () => {
			const offsetState = { idx: 0 }
			expect(osc.readInt64(dv([127, 255, 255, 255, 255, 255, 255, 255]), offsetState)).toBe(9223372036854775807n)
			expect(offsetState.idx).toBe(8)
		})

		test('readInt64 of a negative value', () => {
			expect(osc.readInt64(dv([255, 255, 255, 255, 255, 255, 255, 254]), { idx: 0 })).toBe(-2n)
		})

		test('readInt64 at an offset', () => {
			const offsetState = { idx: 4 }
			expect(osc.readInt64(dv([9, 9, 9, 9, 0, 0, 0, 1, 0, 0, 0, 2]), offsetState)).toBe(0x100000002n)
			expect(offsetState.idx).toBe(12)
		})

		test('writeInt64 of a bigint', () => {
			expect(toArray(osc.writeInt64(9223372036854775807n))).toEqual([127, 255, 255, 255, 255, 255, 255, 255])
			expect(toArray(osc.writeInt64(-2n))).toEqual([255, 255, 255, 255, 255, 255, 255, 254])
			expect(toArray(osc.writeInt64(0x100000002n))).toEqual([0, 0, 0, 1, 0, 0, 0, 2])
		})

		test('writeInt64 of an integer number', () => {
			expect(toArray(osc.writeInt64(-2))).toEqual([255, 255, 255, 255, 255, 255, 255, 254])
		})

		test('writeInt64 of a number truncates fractions, throws for NaN, and clamps infinities', () => {
			expect(osc.readInt64(dv(osc.writeInt64(-1.5)), { idx: 0 })).toBe(-1n)
			expect(() => osc.writeInt64(NaN)).toThrow("An int64 ('h') value can't be NaN")
			expect(osc.readInt64(dv(osc.writeInt64(Infinity)), { idx: 0 })).toBe(2n ** 63n - 1n)
			expect(osc.readInt64(dv(osc.writeInt64(-Infinity)), { idx: 0 })).toBe(-(2n ** 63n))
		})

		test('writeInt64 of a numeric string, such as a config value, reading integers exactly', () => {
			expect(osc.readInt64(dv(untypedOsc.writeInt64('5')), { idx: 0 })).toBe(5n)
			expect(osc.readInt64(dv(untypedOsc.writeInt64(' -5 ')), { idx: 0 })).toBe(-5n)
			expect(osc.readInt64(dv(untypedOsc.writeInt64('+9007199254740993')), { idx: 0 })).toBe(9007199254740993n)
			expect(osc.readInt64(dv(untypedOsc.writeInt64('99999999999999999999')), { idx: 0 })).toBe(2n ** 63n - 1n)
			expect(osc.readInt64(dv(untypedOsc.writeInt64('-1.5')), { idx: 0 })).toBe(-1n)
			expect(osc.readInt64(dv(untypedOsc.writeInt64('1e3')), { idx: 0 })).toBe(1000n)
		})

		test('writeInt64 throws for a value that is not a number, rather than writing an arbitrary one', () => {
			for (const val of ['abc', '', ' ', { high: 0, low: 5 }, null, undefined, true]) {
				expect(() => untypedOsc.writeInt64(val)).toThrow("An int64 ('h') value must be a bigint")
			}
		})

		test('writeInt64 clamps values outside the int64 range, rather than wrapping', () => {
			expect(toArray(osc.writeInt64(2n ** 64n))).toEqual([127, 255, 255, 255, 255, 255, 255, 255])
			expect(toArray(osc.writeInt64(-(2n ** 64n)))).toEqual([128, 0, 0, 0, 0, 0, 0, 0])
		})

		test('writeInt64 into a DataView at an offset returns the whole buffer', () => {
			const view = new DataView(new ArrayBuffer(12))
			expect(toArray(osc.writeInt64(1n, view, 4))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
			expect(toArray(osc.writeInt64(2n, new DataView(new ArrayBuffer(8))))).toEqual([0, 0, 0, 0, 0, 0, 0, 2])
		})
	})
})

describe('Characters', () => {
	test('readChar32', () => {
		const offsetState = { idx: 0 }
		expect(osc.readChar32(dv([0, 0, 0, 122]), offsetState)).toBe('z')
		expect(offsetState.idx).toBe(4)
	})

	test('readChar32 reads a code point, and a value that is not one as the replacement character', () => {
		expect(osc.readChar32(dv([0, 1, 0xf6, 0]), { idx: 0 })).toBe('😀')
		expect(osc.readChar32(dv([0xff, 0xff, 0xff, 0xff]), { idx: 0 })).toBe('\ufffd')
	})

	test('writeChar32 writes the code point of a character', () => {
		expect(toArray(osc.writeChar32('z'))).toEqual([0, 0, 0, 122])
		expect(toArray(osc.writeChar32('é'))).toEqual([0, 0, 0, 233])
		expect(toArray(osc.writeChar32('😀'))).toEqual([0, 1, 0xf6, 0])
	})

	test('writeChar32 throws for anything but exactly one character', () => {
		expect(() => osc.writeChar32('')).toThrow("A 'c' value must be a string of exactly one character")
		expect(() => osc.writeChar32('zebra')).toThrow("A 'c' value must be a string of exactly one character")
	})

	test('writeChar32 into a DataView at an offset', () => {
		const view = new DataView(new ArrayBuffer(8))
		expect(toArray(osc.writeChar32('a', view, 4))).toEqual([0, 0, 0, 0, 0, 0, 0, 97])
	})
})

describe('Blobs', () => {
	const oscBlob = [0, 0, 0, 3, 0x63, 0x61, 0x74, 0]
	const rawData = [0x63, 0x61, 0x74]

	test('readBlob', () => {
		const offsetState = { idx: 0 }
		const actual = osc.readBlob(dv([...oscBlob, 1, 2, 3, 4]), offsetState)
		expect(actual).toBeInstanceOf(Uint8Array)
		expect(toArray(actual)).toEqual(rawData)
		expect(offsetState.idx).toBe(8)
	})

	test('readBlob of an unpadded (multiple of 4) blob', () => {
		const offsetState = { idx: 0 }
		expect(toArray(osc.readBlob(dv([0, 0, 0, 4, 1, 2, 3, 4]), offsetState))).toEqual([1, 2, 3, 4])
		expect(offsetState.idx).toBe(8)
	})

	test('readBlob of an empty blob', () => {
		const offsetState = { idx: 0 }
		expect(toArray(osc.readBlob(dv([0, 0, 0, 0]), offsetState))).toEqual([])
		expect(offsetState.idx).toBe(4)
	})

	test('readBlob returns a view onto the source data, not a copy', () => {
		const source = new Uint8Array([0, 0, 0, 1, 9, 0, 0, 0])
		const blob = osc.readBlob(new DataView(source.buffer), { idx: 0 })
		source[4] = 7
		expect(blob[0]).toBe(7)
	})

	test.each([
		{ name: 'Uint8Array', data: new Uint8Array(rawData) },
		{ name: 'Buffer', data: Buffer.from(rawData) },
		{ name: 'ArrayBuffer', data: new Uint8Array(rawData).buffer },
		{ name: 'plain array', data: rawData },
	])('writeBlob from a $name', ({ data }) => {
		const actual = osc.writeBlob(data)
		expect(actual).toBeInstanceOf(Uint8Array)
		expect(toArray(actual)).toEqual(oscBlob)
	})

	test('writeBlob pads to a multiple of four bytes', () => {
		expect(toArray(osc.writeBlob([]))).toEqual([0, 0, 0, 0])
		expect(toArray(osc.writeBlob([1, 2, 3, 4]))).toEqual([0, 0, 0, 4, 1, 2, 3, 4])
		expect(toArray(osc.writeBlob([1, 2, 3, 4, 5]))).toEqual([0, 0, 0, 5, 1, 2, 3, 4, 5, 0, 0, 0])
	})
	test('writeBlob clamps numbers in an array to bytes', () => {
		expect(toArray(osc.writeBlob([300, -1, 1.5]))).toEqual([0, 0, 0, 3, 255, 0, 1, 0])
	})
	test('writeBlob throws for something that is not binary data', () => {
		for (const value of [{}, 'abc', null, { type: 'Buffer', data: [1, 2] }]) {
			expect(() => untypedOsc.writeBlob(value)).toThrow("A blob ('b') value must be")
		}
	})
})

describe('MIDI', () => {
	test('readMIDIBytes', () => {
		const offsetState = { idx: 4 }
		const actual = osc.readMIDIBytes(dv([9, 9, 9, 9, 1, 144, 69, 101]), offsetState)
		expect(actual).toBeInstanceOf(Uint8Array)
		expect(toArray(actual)).toEqual([1, 144, 69, 101])
		expect(offsetState.idx).toBe(8)
	})

	test('writeMIDIBytes', () => {
		expect(toArray(osc.writeMIDIBytes([1, 144, 69, 101]))).toEqual([1, 144, 69, 101])
		expect(toArray(osc.writeMIDIBytes(new Uint8Array([1, 144, 69, 101])))).toEqual([1, 144, 69, 101])
	})

	test('writeMIDIBytes throws for anything but 4 bytes', () => {
		expect(() => osc.writeMIDIBytes([1, 2])).toThrow("A MIDI ('m') value must be exactly 4 bytes")
		expect(() => osc.writeMIDIBytes([1, 2, 3, 4, 5])).toThrow("A MIDI ('m') value must be exactly 4 bytes")
	})
	test('writeMIDIBytes copies its input', () => {
		const input = new Uint8Array([1, 144, 69, 101])
		expect(osc.writeMIDIBytes(input)).not.toBe(input)
	})
	test('writeMIDIBytes clamps numbers to bytes', () => {
		expect(toArray(osc.writeMIDIBytes([256, -1, 144.7, 69]))).toEqual([255, 0, 144, 69])
	})
})

describe('Colours', () => {
	test('readColor converts alpha to 0..1', () => {
		const offsetState = { idx: 0 }
		expect(osc.readColor(dv([128, 64, 192, 255]), offsetState)).toEqual({ r: 128, g: 64, b: 192, a: 1 })
		expect(offsetState.idx).toBe(4)
		expect(osc.readColor(dv([0, 255, 0, 77]), { idx: 0 })).toEqual({ r: 0, g: 255, b: 0, a: 77 / 255 })
	})

	test('writeColor rounds alpha to a byte', () => {
		expect(toArray(osc.writeColor({ r: 128, g: 64, b: 192, a: 1 }))).toEqual([128, 64, 192, 255])
		expect(toArray(osc.writeColor({ r: 0, g: 255, b: 0, a: 0.5 }))).toEqual([0, 255, 0, 128])
		expect(toArray(osc.writeColor({ r: 1, g: 2, b: 3, a: 0 }))).toEqual([1, 2, 3, 0])
	})
	test('writeColor rounds, and clamps out of range channels and alpha', () => {
		expect(toArray(osc.writeColor({ r: 300, g: -1, b: 127.6, a: 2 }))).toEqual([255, 0, 128, 255])
		expect(toArray(osc.writeColor({ r: 0, g: 0, b: 0, a: -0.5 }))).toEqual([0, 0, 0, 0])
	})
	test('writeColor throws for a missing or NaN channel', () => {
		expect(() => osc.writeColor({ r: NaN, g: 0, b: 0, a: 1 })).toThrow("An 'r' value must be an object")
		expect(() => untypedOsc.writeColor({ r: 1, g: 2, b: 3 })).toThrow("An 'r' value must be an object")
		expect(() => untypedOsc.writeColor(null)).toThrow("An 'r' value must be an object")
	})
})

describe('Type-only arguments', () => {
	test('readers return a fixed value and do not move the offset', () => {
		expect(osc.readTrue()).toBe(true)
		expect(osc.readFalse()).toBe(false)
		expect(osc.readNull()).toBe(null)
		expect(osc.readImpulse()).toBe(1.0)
	})
})

describe('Time tags', () => {
	const specs: Array<{ name: string; bytes: number[]; timeTag: OscReadTimeTag }> = [
		{
			name: 'with seconds only',
			// May 4, 2014 at 0:00:00 UTC.
			bytes: [215, 15, 243, 112, 0, 0, 0, 0],
			timeTag: { raw: [3608146800, 0], native: 1399158000 * 1000 },
		},
		{
			name: 'with fractions of a second',
			bytes: [215, 15, 243, 112, 128, 0, 0, 0],
			timeTag: { raw: [3608146800, 4294967296 / 2], native: 1399158000 * 1000 + 500 },
		},
		{
			name: 'at the epoch',
			bytes: [131, 170, 126, 128, 0, 0, 0, 0],
			timeTag: { raw: [2208988800, 0], native: 0 },
		},
	]

	test.each(specs)('readTimeTag $name', ({ bytes, timeTag }) => {
		const offsetState = { idx: 0 }
		expect(osc.readTimeTag(dv(bytes), offsetState)).toEqual(timeTag)
		expect(offsetState.idx).toBe(8)
	})

	test.each(specs)('writeTimeTag $name', ({ bytes, timeTag }) => {
		expect(toArray(osc.writeTimeTag(timeTag))).toEqual(bytes)
	})

	test.each(specs)('writeTimeTag from a native-only time tag $name', ({ bytes, timeTag }) => {
		expect(toArray(osc.writeTimeTag({ native: timeTag.native }))).toEqual(bytes)
	})

	test('readTimeTag of [0, 1] ("immediately") uses the current time', () => {
		vi.useFakeTimers({ now: 1234567 })
		expect(osc.readTimeTag(dv([0, 0, 0, 0, 0, 0, 0, 1]), { idx: 0 })).toEqual({ raw: [0, 1], native: 1234567 })
	})

	test('writeTimeTag writes both halves as unsigned, clamped to 32 bits', () => {
		expect(toArray(osc.writeTimeTag({ raw: [0xffffffff, 0x80000000] }))).toEqual([255, 255, 255, 255, 128, 0, 0, 0])
		expect(toArray(osc.writeTimeTag({ raw: [2 ** 33, -1] }))).toEqual([255, 255, 255, 255, 0, 0, 0, 0])
	})

	test('writeTimeTag of the "immediately" time tag', () => {
		expect(toArray(osc.writeTimeTag({ raw: [0, 1] }))).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
	})

	test('jsToNTPTime carries a fraction that rounds up to a whole second', () => {
		expect(osc.jsToNTPTime(999.99999999999)).toEqual([osc.SECS_70YRS + 1, 0])
		expect(toArray(osc.writeTimeTag({ native: 999.99999999999 }))).toEqual([131, 170, 126, 129, 0, 0, 0, 0])
	})

	test('ntpToJSTime and jsToNTPTime', () => {
		expect(osc.ntpToJSTime(3608146800, 2147483648)).toBe(1399158000500)
		expect(osc.jsToNTPTime(1399158000500)).toEqual([3608146800, 2147483648])
		expect(osc.jsToNTPTime(0)).toEqual([osc.SECS_70YRS, 0])
		expect(osc.ntpToJSTime(osc.SECS_70YRS, 0)).toBe(0)
	})

	describe('osc.timeTag', () => {
		test('now', () => {
			vi.useFakeTimers({ now: 1399158000250 })
			const expected = { raw: [3608146800, osc.TWO_32 / 4] }
			expect(osc.createOscTimeTag()).toEqual(expected)
			expect(osc.createOscTimeTag(0)).toEqual(expected)
		})

		test('in the future', () => {
			expect(osc.createOscTimeTag(10.5, 1000)).toEqual({ raw: osc.jsToNTPTime(1000 + 10500) })
			expect(osc.createOscTimeTag(0.1, 2000)).toEqual({ raw: osc.jsToNTPTime(2100) })
		})

		test('in the past', () => {
			expect(osc.createOscTimeTag(-1000, 9000)).toEqual({ raw: osc.jsToNTPTime(9000 - 1000000) })
			expect(osc.createOscTimeTag(-0.25, 1000)).toEqual({ raw: osc.jsToNTPTime(750) })
		})

		test('carries fractions of a second over into whole seconds', () => {
			expect(osc.createOscTimeTag(0.75, 1500)).toEqual({ raw: [osc.SECS_70YRS + 2, osc.TWO_32 / 4] })
		})

		test('carries a fraction that rounds up to a whole second', () => {
			expect(osc.createOscTimeTag(0.99999999999, 1000)).toEqual({ raw: [osc.SECS_70YRS + 2, 0] })
		})

		test('relative to a provided time', () => {
			const time = Date.parse('2015-01-01')
			expect(osc.createOscTimeTag(0, time)).toEqual({ raw: osc.jsToNTPTime(time) })
		})

		test('relative to a "now" of 0 (the epoch)', () => {
			vi.useFakeTimers({ now: 5000 })
			expect(osc.createOscTimeTag(0, 0)).toEqual({ raw: [osc.SECS_70YRS, 0] })
		})

		test('carries fractions summing to exactly one second over into the seconds', () => {
			expect(osc.createOscTimeTag(0.5, 500)).toEqual({ raw: [osc.SECS_70YRS + 1, 0] })
		})
	})
})

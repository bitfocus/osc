@companion-app/osc
==================

A library for reading and writing [Open Sound Control](https://opensoundcontrol.stanford.edu) (OSC) packets in Node.js, and sending and receiving them over UDP and TCP.

It is a general purpose OSC library, for any Node.js application. It is maintained by [Bitfocus](https://bitfocus.io), primarily for [Companion](https://github.com/bitfocus/companion) and its modules, many of which talk OSC to the devices they control.

It started as a fork of [osc.js](https://github.com/colinbdclark/osc.js) by [Colin Clark](https://colinclark.org) (the `osc` package on npm). If you are coming from that, see [Migrating from osc](#migrating-from-osc).

* Supports all of the OSC 1.0 and 1.1 argument types, including arrays (nested too), 64-bit integers, doubles, time tags, colours and MIDI messages.
* UDP, including broadcast, multicast, and IPv6 (dual-stack too).
* TCP, with OSC 1.1 SLIP framing, OSC 1.0 size-count framing, or none.
* Written in TypeScript, with no runtime dependencies. Requires Node.js 26 or later.

Installing
----------

    yarn add @companion-app/osc

Quick start
-----------

```javascript
import { OscUdpPort } from "@companion-app/osc";

const port = new OscUdpPort({ localPort: 57121 });

port.on("message", (message, timeTag, info) => {
    // eg { address: "/volume", args: [{ type: "f", value: 0.5 }] }, from info.address:info.port
    console.log(message.address, message.args, info);
});

port.on("error", (error) => console.error(error));

port.on("ready", () => {
    port.send({ address: "/s_new", args: [{ type: "s", value: "default" }, { type: "i", value: 100 }] }, "127.0.0.1", 57110);
});

port.open();
```

Entry points
------------

The package is split up by what you need, so that you can import things by name, and bundlers can leave out the rest:

| Import from | For | Exports |
| --- | --- | --- |
| `@companion-app/osc` | Sending and receiving over UDP and TCP | `OscUdpPort`, `OscTcpPort`, `createOscTimeTag`, and the [types](#types) |
| `@companion-app/osc/codec` | Encoding and decoding packets, without a port | `readOscPacket`, `readOscPacketWithLength`, `writeOscPacket`, `readOscMessage`, `writeOscMessage`, `writeOscBundle` |
| `@companion-app/osc/transport` | [Writing your own transport](#writing-your-own-transport) | `OscPort`, `OscStreamPort`, `closedPortError`, `emitClosedPortError` |
| `@companion-app/osc/framing` | Framing data for a stream yourself | `slip`, `sizeCount` |

Ports
-----

`OscUdpPort` and `OscTcpPort` are [EventEmitters](https://nodejs.org/api/events.html), with these methods:

| Method | Description |
| --- | --- |
| `open()` | Opens the port: binds the UDP socket, or connects to the TCP server. `OscTcpPort` also takes `open(address?, port?)`, to connect somewhere other than its options say |
| `send(packet, address?, port?)` | Sends a message or bundle. For UDP, to the given address and port, or else the `remoteAddress` and `remotePort` options. For TCP, `send(packet)`, to the connected peer. In TypeScript, packets and these arguments are type-checked, so eg `{ type: "f", value: "abc" }` is a compile error |
| `sendAsync(packet, address?, port?)` | Sends a packet as `send()` does, but returns a `Promise`, which resolves once the packet has been sent (for UDP, handed to the network; for TCP, written to the connection), and rejects if the packet is invalid, the port isn't open, or sending it fails. These failures are reported only to the caller, not as `error` events, so they can be told apart from the connection itself failing, which is still an `error` event |
| `close()` | Closes the port. For TCP, anything already sent is flushed, and then the connection is closed in both directions, without waiting for the other end to close its side. A closed port can be opened again, by calling `open()` |

These properties, which are read-only:

| Property | Description |
| --- | --- |
| `socket` | The underlying `dgram.Socket` or `net.Socket`. For UDP, only while the port is open: it is `undefined` before `open()`, and again as soon as `close()` is called (or binding fails). For TCP, from `open()` on, and it is reused when reopening |
| `options` | The port's copy of its options, with the defaults filled in |

And these events:

| Event | Arguments | Description |
| --- | --- | --- |
| `open` | `socket` | The underlying socket has been opened (for UDP, bound). `ready` follows |
| `ready` | | The port is ready to send and receive. For TCP, once connected |
| `message` | `message`, `timeTag`, `info` | A message was received; `timeTag` is that of its bundle, if it was in one |
| `bundle` | `bundle`, `timeTag`, `info` | A bundle was received. A `bundle` or `message` event follows for each packet in it |
| `osc` | `packet`, `info` | A packet (message or bundle) was received |
| `raw` | `data`, `info` | The bytes of each packet received, as a `Uint8Array` |
| `data` | `data`, `info` | Each chunk of data the socket received, before it is decoded (and, for TCP, before the packets are reassembled from the framing) |
| `close` | `hadError` | The port closed. For TCP, `hadError` says whether that was due to an error; for UDP it is `undefined` |
| `error` | `error` | Something went wrong, such as a socket error, `send()` failing (an invalid packet, which isn't sent, a port that isn't open, or for UDP no address to send to), or an exception thrown by one of your `message`, `bundle` or `osc` listeners. Always an `Error`; socket errors have a `code`, such as `"EADDRINUSE"` |
| `decodeError` | `error`, `info` | Data was received that couldn't be decoded: a malformed packet, or for TCP a framing error such as an oversized packet. The data is dropped |

For UDP, `info` is the sender's `dgram.RemoteInfo` (`address`, `port`, `family` and `size`). For TCP, it is `undefined`.

> [!IMPORTANT]
> As with any Node.js `EventEmitter`, an `error` event with no listener throws, which crashes the process unless something catches it. Always listen for `error`. Malformed packets received are emitted as `decodeError` instead, so that anyone on the network who sends one can't crash an application that forgot to; listen for `decodeError` too if you want to know about them.

Both take an `options` object. All the options are optional, and the port keeps its own copy.

### UDP options

| Option | Description | Default |
| --- | --- | --- |
| `localAddress` | The address to bind to. `"0.0.0.0"` is all IPv4 addresses, and `"::"` all IPv6 addresses (and, dual-stack, all IPv4 addresses too). A loopback address such as `"127.0.0.1"` receives only from this machine, and can't send to others (sending fails with `EINVAL`) | `"0.0.0.0"`, or `"::"` if `type` is `"udp6"` |
| `localPort` | The port to bind to. Set it to receive packets sent to a known port | 0, any free port |
| `remoteAddress` | The address to send to, when `send()` isn't given one. With neither, sending fails | |
| `remotePort` | The port to send to, when `send()` isn't given one. With neither, sending fails | |
| `type` | `"udp4"` (IPv4) or `"udp6"` (IPv6) | `"udp6"` if `localAddress` is an IPv6 address, otherwise `"udp4"` |
| `reuseAddr` | Let other sockets bind to the same address and port (`SO_REUSEADDR`), such as other programs listening for the same multicast or broadcast packets | `false` |
| `ipv6Only` | For a udp6 socket, use only IPv6. Otherwise a udp6 socket on `"::"` also receives from IPv4 hosts (at IPv4-mapped addresses such as `"::ffff:192.0.2.1"`), and IPv4 addresses given to `send()` are mapped for you | `false` |
| `broadcast` | Allow sending to broadcast addresses. Broadcast is IPv4 only, so this needs a udp4 socket | `false` |
| `multicastTTL` | The time to live (number of hops) of multicast packets | |
| `multicastMembership` | The multicast groups to join: an address, or an array of addresses or `{ address, interface }` objects | |
| `socket` | An existing `dgram.Socket` to use, which you configure and bind; give `type` too if it is a udp6 socket. The port can send as soon as it is constructed, emits `open` and `ready` once the constructor has returned, and passes on the socket's `message`, `error` and `close` events | |
| `strictTypes` | Require every argument sent to be typed, rather than inferring the types of plain values (see [Arguments](#arguments)) | `false` |
| `lenientAddresses` | Accept addresses that don't start with `/`, both received and sent (see [Addresses](#addresses)) | `false` |

### TCP options

| Option | Description | Default |
| --- | --- | --- |
| `address` | The address to connect to | `"127.0.0.1"` |
| `port` | The port to connect to, when `open()` isn't given one. With neither, opening fails | |
| `framing` | How packets are delimited in the stream, both sent and received: `"slip"`, SLIP (RFC 1055) with an END byte at each end of each packet, as OSC 1.1 requires; `"size-count"`, each packet prefixed with its size as a big-endian int32, as OSC 1.0 recommended; or `"none"`, no framing at all. `"none"` conforms to neither version of OSC: each chunk of data received is read as one or more whole packets, back to back, which only works while no packet is split across chunks (small packets) and a bundle comes last in its chunk (a bundle has no size, so it takes up the rest of the chunk), but some devices expect it | `"slip"` |
| `socket` | An existing `net.Socket` to use, such as one accepted by a `net.Server`, instead of connecting. The port listens to it straight away, and emits `open` once the constructor has returned; then `ready` too, if the socket is already connected, or else once it connects | |
| `strictTypes` | Require every argument sent to be typed, rather than inferring the types of plain values (see [Arguments](#arguments)) | `false` |
| `lenientAddresses` | Accept addresses that don't start with `/`, both received and sent (see [Addresses](#addresses)) | `false` |

Packets
-------

Packets are plain objects. A message has an address and an array of arguments:

```javascript
{
    address: "/carrier/freq",
    args: [{ type: "f", value: 440.4 }]
}
```

A bundle has a time tag, and an array of packets, each a message or another bundle:

```javascript
{
    timeTag: createOscTimeTag(0.5), // half a second from now
    packets: [
        { address: "/one", args: [{ type: "i", value: 1 }] },
        { address: "/two", args: [] }
    ]
}
```

### Arguments

Arguments are `{ type, value }` objects, where `type` is the OSC type tag. Received arguments always have this form. Arrays are arrays of arguments.

| Type | Value | Example |
| --- | --- | --- |
| `i` | int32, as a number | `{ type: "i", value: 42 }` |
| `f` | float32, as a number | `{ type: "f", value: 0.5 }` |
| `d` | float64 (double), as a number | `{ type: "d", value: 0.1 }` |
| `h` | int64, as a `bigint` (when sending, a number or a numeric string works too) | `{ type: "h", value: 9007199254740993n }` |
| `s` | string | `{ type: "s", value: "hello" }` |
| `S` | symbol (an alternative string) | `{ type: "S", value: "name" }` |
| `c` | a character, as a string of one character | `{ type: "c", value: "a" }` |
| `b` | blob, as a `Uint8Array` (when sending, a `Buffer`, `ArrayBuffer`, other typed array or array of numbers works too) | `{ type: "b", value: new Uint8Array([1, 2, 3]) }` |
| `t` | time tag | `{ type: "t", value: createOscTimeTag() }` |
| `r` | RGBA colour, with `r`, `g` and `b` from 0 to 255 and `a` from 0 to 1 | `{ type: "r", value: { r: 255, g: 128, b: 0, a: 1 } }` |
| `m` | MIDI message: exactly 4 bytes, the port id, status, data 1 and data 2 | `{ type: "m", value: new Uint8Array([0, 144, 69, 101]) }` |
| `T`, `F` | true, false | `{ type: "T" }` |
| `N` | nil (read as `null`) | `{ type: "N" }` |
| `I` | impulse (read as 1) | `{ type: "I" }` |

When sending, an argument can also be a plain value, whose type is inferred: a boolean is `T` or `F`, a string `s`, an integer `i` (or `f` if it doesn't fit in an int32), any other number `f`, a `bigint` `h`, `null` or `undefined` `N`, and a `Uint8Array` or `ArrayBuffer` `b`. Set the `strictTypes` option to `true` to require every argument to be typed instead.

Values that don't fit their type are clamped to the nearest value that does, rather than wrapping around: an int32 above 2^31 - 1 is sent as 2^31 - 1, and a colour channel above 255 as 255.

Values of the wrong type are converted where that is unambiguous, such as values from a config field, and otherwise the packet is invalid (and isn't sent):

* A numeric type (`i`, `f` or `d`) takes a number, a `bigint`, or a numeric string, so `{ type: "i", value: "5" }` sends 5. Anything else, such as `"abc"` or a missing value, is invalid, rather than being sent as NaN or 0. An integer type (`i` or `h`) can't be NaN either.
* A string type (`s` or `S`) takes a string, or a number, `bigint` or boolean, which is converted, so `{ type: "s", value: 5 }` sends `"5"`. Anything else, such as `undefined`, is invalid, rather than being sent as `"undefined"`. A string can't contain a null character.
* A character (`c`) must be a string of exactly one character (which may be an emoji, sent as its code point), rather than being truncated to its first character.
* A blob (`b`) or MIDI message (`m`) must be binary data or an array of numbers; a string, or a `Buffer` that went through JSON (`{ type: "Buffer", data: [...] }`), is invalid. A MIDI message must be exactly 4 bytes.
* A colour (`r`) must have `r`, `g`, `b` and `a` numbers.
* A time tag (`t`) must have a `raw` array or a `native` number.

Note that `JSON.stringify` can't serialise a `bigint`, so a received packet with an `h` argument can't be logged with it as it is.

### Addresses

A message's address must start with `/`, as OSC requires, and packets received with any other address are malformed, and dropped (with a `decodeError`). For devices that don't follow this, the `lenientAddresses` option accepts any address that isn't empty and doesn't start with `#` (which marks a bundle), when receiving and when sending.

### Time tags

A time tag is `{ raw: [seconds, fractions] }`, NTP time: seconds since 1900, and fractions of a second in units of 2^-32 seconds. Or, when sending, `{ native: milliseconds }`, a JavaScript time. Received time tags have both. `{ raw: [0, 1] }` means "immediately".

`createOscTimeTag(secondsFromNow, now)` makes a time tag relative to now (or to `now`, in milliseconds since 1970), so `createOscTimeTag(10)` is ten seconds in the future.

Time tags are only carried: this library doesn't delay the delivery of bundles until their time.

### Types

The main entry point exports TypeScript types for everything above. Packets have one type as they are read, and a looser one for writing:

| Read | For writing | |
| --- | --- | --- |
| `OscPacket` | `OscPacketInput` | A message or a bundle |
| `OscMessage` | `OscMessageInput` | A message. For writing, `args` is optional, and can be a single argument |
| `OscBundle` | `OscBundleInput` | A bundle |
| `OscArgument` | `OscArgumentInput` | An argument, or an array of them. For writing, a plain value too |
| `OscMetaArgument` | `OscMetaArgumentInput` | A `{ type, value }` argument |
| `OscArgumentValue` | | The value of a read argument |
| `OscReadTimeTag` | `OscTimeTag` | A time tag; read ones have both `raw` and `native` |

As well as `OscArgumentType` (the type tags), `OscColor`, `OscBinaryInput`, `OscOptions`, `OscUdpPortOptions`, `OscTcpPortOptions`, `OscStreamFraming` and `OscPortEvents`. The `info` of a UDP port's events is Node's `dgram.RemoteInfo`.

Encoding without a port
-----------------------

`@companion-app/osc/codec` reads and writes packets to and from bytes:

```javascript
import { readOscPacket, writeOscPacket } from "@companion-app/osc/codec";

const bytes = writeOscPacket({ address: "/volume", args: [0.5] }); // a Uint8Array
const packet = readOscPacket(bytes); // { address: "/volume", args: [{ type: "f", value: 0.5 }] }
```

`writeOscPacket(packet, options)` takes the same `strictTypes` and `lenientAddresses` options as the ports, and `readOscPacket(bytes, options)` the `lenientAddresses` option. `readOscMessage` and `writeOscMessage` do the same for just messages, and `writeOscBundle` for just bundles; read a bundle with `readOscPacket`. Reading throws an `Error` for a malformed packet, and writing for an invalid one.

Bytes left over after a message are ignored, as some devices pad their datagrams with junk. To read a packet from data that may continue with more, such as several packets back to back from an unframed stream, `readOscPacketWithLength(bytes, options)` returns `{ packet, byteLength }`, where `byteLength` is how many bytes the packet took up. A message ends after its last argument; a bundle has no size of its own, so it takes up all of the data.

Writing your own transport
--------------------------

The transports that osc.js had and this fork doesn't (Web Sockets, serial ports) can be provided by an application or a separate package, using `@companion-app/osc/transport`. A transport is a subclass of one of:

* `OscPort`, for message-based transports, where each chunk of data received is one whole packet (like UDP, or Web Sockets).
* `OscStreamPort`, for stream-based transports (like TCP, or serial ports). It frames the packets sent, and reassembles those received from data that may arrive split across chunks, as its `framing` option says (SLIP by default).

The subclass implements `sendRaw(encoded)` to write the encoded bytes (a `Buffer`, when called by `send()`), emitting an `error` if that fails. It can also implement `sendRawAsync(encoded)`, returning a `Promise` that resolves once the bytes have been sent, and rejects (rather than emitting an `error`) if that fails, for `sendAsync()`; without it, `sendAsync()` resolves once `sendRaw()` returns. `closedPortError()` makes the error for a port that isn't open. It emits `data` (with the bytes, and optionally some information about where they came from, which the `message` and other events pass on as `info`) for each chunk it receives, and emits `ready`, `close` and `error` as appropriate. It usually also implements `open()` and `close()`. Encoding, decoding, framing, and the `osc`, `message`, `bundle`, `raw` and `decodeError` events are all handled by the base class, whose protected `encodePacket(packet)` and `decodePacket(data, info)` a subclass can override.

An `OscStreamPort` subclass that starts a new stream, such as by reconnecting, should call the protected `resetDecoder()` first, so that a packet cut short at the end of the old stream isn't joined to the start of the new one. Both framing decoders also have a `reset()` method, for a transport that uses them itself.

```javascript
import { emitClosedPortError, OscStreamPort } from "@companion-app/osc/transport";

class OscSerialPort extends OscStreamPort {
    constructor(options) {
        super(options);
        this.serialPort = options.serialPort; // eg a SerialPort from the serialport package
    }

    open() {
        this.serialPort.on("data", (data) => this.emit("data", data, undefined));
        this.serialPort.on("error", (err) => this.emit("error", err));
        this.serialPort.on("close", () => this.emit("close"));
        this.serialPort.on("open", () => this.emit("ready"));
        this.serialPort.open();
    }

    sendRaw(encoded) {
        if (!this.serialPort.isOpen) {
            emitClosedPortError(this);
            return;
        }
        this.serialPort.write(encoded);
    }

    close() {
        this.serialPort.close();
    }
}
```

For transports that frame data themselves, `@companion-app/osc/framing` has the codecs: `slip` for SLIP and `sizeCount` for size-count, each with `encode(bytes)` and a `Decoder` that reassembles packets from chunks of data:

```javascript
import { slip } from "@companion-app/osc/framing";

const decoder = new slip.Decoder({
    onMessage: (packet) => console.log(packet), // each whole packet, as a Uint8Array
    onError: (msgBuffer, message) => console.error(message),
    maxMessageSize: 10485760 // the default, 10MB
});
decoder.decode(chunk);
```

`sizeCount.Decoder` takes the same options, except that its `onError(message)` is only given the message (as the data received so far is discarded). `slip.Decoder` also takes `bufferSize`, the size its buffer starts at (1KB by default).

See [`tests/custom-transports.test.ts`](tests/custom-transports.test.ts) for working stream and message transports built this way.

Migrating from osc
------------------

This package was forked from version 2.4.5 of the [`osc`](https://www.npmjs.com/package/osc) package (osc.js), and keeps its shape, but with clearer names, fewer pieces, and a lot of fixes. To move code across:

1. Make sure it runs on Node.js 26 or later. (For a Companion module, that means the `node26` runtime, in `companion/manifest.json`.)
2. Swap the dependency: `yarn remove osc && yarn add @companion-app/osc` (or the npm equivalent). If your project has its own type declarations for `osc`, delete them, and use [this package's types](#types) instead (see [TypeScript](#typescript)).
3. Update the imports and names, using the tables below.
4. Update the code that reads received arguments, which are now always an array of `{ type, value }` objects (see below).
5. Check the code that handles errors, and anything else under [Behaviour that changed](#behaviour-that-changed).

The package is an ES module. CommonJS code can still `require()` it, eg `const { OscUdpPort } = require("@companion-app/osc")`.

### Names

`osc` had a single default export; this package has named exports, from the entry point for what you need.

| `osc` | `@companion-app/osc` |
| --- | --- |
| `import osc from "osc"` / `require("osc")` | `import { … } from "@companion-app/osc"` (or `/codec`, `/transport`, `/framing`) |
| `osc.UDPPort` | `OscUdpPort` |
| `osc.TCPSocketPort` | `OscTcpPort` |
| `osc.timeTag(secs, now)` | `createOscTimeTag(secs, now)` |
| `osc.readPacket`, `osc.writePacket` | `readOscPacket`, `writeOscPacket` from `@companion-app/osc/codec` |
| `osc.readMessage`, `osc.writeMessage`, `osc.writeBundle` | `readOscMessage`, `writeOscMessage`, `writeOscBundle` from `@companion-app/osc/codec` |
| `osc.readBundle` | `readOscPacket` from `@companion-app/osc/codec`; `readBundle` was the same function, and read messages too |
| `osc.Port`, `osc.SLIPPort` | `OscPort`, `OscStreamPort` from `@companion-app/osc/transport` |
| `osc.Relay` | Removed; listen for the `osc` (or `raw`) events of one port and `send()` (or `sendRaw()`) each on another |
| `osc.fireClosedPortSendError` | `emitClosedPortError` from `@companion-app/osc/transport` |
| `port.encodeOSC`, `port.decodeOSC` | The protected `encodePacket`, `decodePacket`, for a transport to override |
| `osc.WebSocketPort`, `osc.SerialPort` | Removed; see [Writing your own transport](#writing-your-own-transport) |
| `osc.readInt32`, `osc.writeString` and the other low-level functions, `osc.Long`, `osc.supportsSerial`, `osc.isNode` and the other flags | Removed |

### Received arguments

`osc` returned arguments in different shapes depending on its options. They now always have one shape: `args` is always an array, and each argument is always a `{ type, value }` object.

| `osc` options | Received `args` with `osc` | Now |
| --- | --- | --- |
| `metadata: true`, with `unpackSingleArgs: false` (or a port, which didn't apply the default) | `[{ type: "f", value: 0.5 }]` | Unchanged |
| `metadata: true`, `unpackSingleArgs: true` | `{ type: "f", value: 0.5 }` for a single argument | `[{ type: "f", value: 0.5 }]` |
| `metadata: false` (the default) | `[0.5]` (or `0.5` for a single argument, from `readMessage` without options or with `unpackSingleArgs: true`) | `[{ type: "f", value: 0.5 }]`, so read `args[0].value` |

So `unpackSingleArgs` is gone, and the `metadata` option, which now only affects sending (requiring every argument sent to be typed), is renamed `strictTypes`. Also:

* 64-bit integers (`h`) are `bigint`s, rather than `Long` objects. Send them as `bigint`s, or numbers typed as `h`; a `Long` (or `{ high, low }`) is no longer accepted, so convert it with `BigInt(long.toString())`. Read values with `Number(value)` if they fit in a number.
* Reading only takes the new `lenientAddresses` option. In TypeScript, passing `{ metadata: true }` to `readOscPacket` or `readOscMessage` is an error, so drop it. When writing, `{ metadata: true }` becomes `{ strictTypes: true }`.

### TCP options

`OscTcpPort` no longer takes `localAddress` and `localPort` as other names for `address` and `port` (they are the server's address and port, not local ones); use `address` and `port`.

And `useSLIP` is replaced by `framing`:

| `osc` | Now | Notes |
| --- | --- | --- |
| `useSLIP: true` (the default) | `framing: "slip"` (the default) | OSC 1.1 |
| `useSLIP: false` | `framing: "size-count"` or `framing: "none"` | With `osc`, `useSLIP: false` stopped decoding SLIP but still sent it, so it didn't work as either. A device's "OSC 1.0" TCP port wants `"size-count"`; use `"none"` only for one that expects raw packets |

### Custom transports

Ports are classes, so a transport extends them, rather than calling the constructor on itself:

```javascript
// osc
osc.SerialPort = function (options) { osc.SLIPPort.call(this, options); };
osc.SerialPort.prototype = Object.create(osc.SLIPPort.prototype);

// @companion-app/osc
class OscSerialPort extends OscStreamPort {}
```

### TypeScript

* Set `module` and `moduleResolution` to `nodenext` (or `moduleResolution` to `bundler`). With the older `node`/`node10` resolution, the `/codec`, `/transport` and `/framing` entry points can't be found, and code compiled to CommonJS with `node16` can't import an ES module.
* The `error` event's argument is typed `Error`. To read a socket error's `code`, annotate the listener as `(err: NodeJS.ErrnoException) => …`; a narrower annotation of your own, such as `{ code: string; message: string }`, doesn't type-check.
* Your own declarations map to this package's types like this: a typed argument (eg `MetaArgument`) is `OscMetaArgument` when read and `OscMetaArgumentInput` when sent; a message is `OscMessage` when read and `OscMessageInput` when sent (and likewise bundles and packets); port options are `OscUdpPortOptions` and `OscTcpPortOptions`; and the sender info is `dgram.RemoteInfo` from `node:dgram`. An argument typed `{ type: string, value }` isn't assignable to them; type `type` as `OscArgumentType`, or write the object inline.
* `port.socket` and `port.options` are read-only.

### Tests

An ES module's exports can't be replaced, so a test can't patch the module object (eg `t.mock.method(osc, "UDPPort")`). Mock the module instead, with named exports: `vi.mock("@companion-app/osc", () => ({ OscUdpPort: FakePort }))`, not `{ default: { UDPPort: FakePort } }`.

### Behaviour that changed

Bugs inherited from `osc` are fixed. Code that relied on them may notice:

* Values that don't fit their type are clamped rather than wrapping, eg an int32 of 2^31 is sent as 2^31 - 1, not -2^31.
* A malformed packet received emits a `decodeError` event, where it emitted `error`, which crashed the process if nothing listened for it. Likewise a TCP framing error, such as an oversized packet. To keep logging them, listen for `decodeError`.
* Sending an invalid packet emits an `error` event and sends nothing, where it emitted the error and then threw.
* Argument values of the wrong type are invalid where they were sent as something else: `{ type: "f", value: "abc" }` was sent as NaN, `{ type: "i" }` and `{ type: "i", value: NaN }` as 0, `{ type: "s" }` as `"undefined"`, `{ type: "c", value: "ab" }` as `"a"`, a blob of `"abc"` as three zero bytes, a colour missing a channel with that channel as 0, and a 3-byte MIDI message padded with a 0 (see [Arguments](#arguments)). Numeric strings and numbers given for `s` and `S` are still converted.
* `OscUdpPort` binds to all addresses (`"0.0.0.0"`) and any free port by default, where it bound to `127.0.0.1:57121`, from which it couldn't send to other machines. It has no default remote address or port, where both defaulted to `127.0.0.1:57121`, so sending without them emits an `error`. `OscTcpPort` has no default port, where it was 57121. Set these options to keep the old behaviour.
* A UDP port given a `socket` passes on the socket's errors, which had no listener, so crashed the process.
* `OscTcpPort.close()` closes the connection fully once what was sent has been flushed, where it only ended its own side, leaving the connection open (and still receiving) until the other end closed it.
* With `framing: "none"`, packets that arrive back to back in one chunk are each read, where all but the first were ignored.
* An untyped integer argument is sent as an int32 (`i`), as most devices expect, where it was sent as a float (`f`), so `args: [5]` sends `i 5`, not `f 5.0`. Type it as `{ type: "f", value: 5 }` to send a float.
* Sending on a TCP port before `open()` emits an `error` event, as for UDP, where it did nothing.
* `ready` is emitted after `open`, as documented, where your own `open` listeners heard it after `ready`. A port given a `socket` emits `open` and `ready` once the constructor has returned, so they can be listened for, where a UDP port emitted them inside the constructor, and a TCP port never emitted `ready` for a connected socket.
* Reopening an `OscTcpPort` discards any partly received packet from the old connection, which was read as the start of the first packet on the new one, delivering a stale message.
* Sending on a closed UDP port emits an `error` event, where it threw (dgram's "Not running" error), so a `try`/`catch` around `send()` no longer sees it; handle it in the `error` listener. Calling `close()` twice, or on a TCP port that was never opened, does nothing, where it threw.
* The `error` event always carries an `Error`; sending on a port that was never opened emitted a string.
* `port.socket` is `undefined` once a UDP port is closed, where it kept the closed socket.
* Writing a string containing a null character throws (or, sending it, emits an `error`), rather than sending a malformed packet.
* A port's options are copied, rather than having the defaults written into the object given; and the options object is optional.
* A closed `OscUdpPort` can be opened again, and so can one that failed to bind (eg with `EADDRINUSE`), which was left unusable.
* Reopening an `OscTcpPort` with `open()` emits each event once, where every reopen added another copy of each event.
* A 64-bit integer value that isn't a number or a `bigint` is converted if it is a numeric string, or else throws, where it was written as 0.
* Reading is more forgiving of, and more correct about, packets from other implementations: messages without a type tag string, nested arrays, bundle element sizes, and blobs in packets that don't start at the beginning of their buffer. But a string with no terminating null (a packet cut short) is malformed, where it was read to the end of the data.
* An address that isn't a string is reported as an invalid address, rather than throwing a `TypeError`. Addresses without a leading `/` can be accepted with the `lenientAddresses` option.
* Time tags are no longer sometimes a second early, and `osc.timeTag(secs, 0)` meant now, where `createOscTimeTag(secs, 0)` means the epoch.

License
-------

osc.js was written by Colin Clark, and this fork is maintained by Bitfocus. It is distributed under either the MIT or the GPL-2.0 license, at your choice (see [`MIT-LICENSE.txt`](MIT-LICENSE.txt) and [`GPL-LICENSE.txt`](GPL-LICENSE.txt)).

Contributing
------------

Contributions are welcome. Please accompany fixes and features with unit tests.

This project uses [Yarn](https://yarnpkg.com) (via Corepack), [TypeScript](https://www.typescriptlang.org) and [Vitest](https://vitest.dev):

    corepack enable
    yarn install
    yarn test

`yarn check-types` type-checks the sources and tests, `yarn lint` runs ESLint and checks the formatting (`yarn format` fixes the formatting), and `yarn build` compiles to `dist`. `yarn test:coverage` also checks coverage, which must stay at 100%.

Releases are made by [release-please](https://github.com/googleapis/release-please), from [conventional commit](https://www.conventionalcommits.org) messages (`feat: …`, `fix: …`).

Contributors
------------

 * @colinbdclark wrote osc.js.
 * @jacoscaz and @xseignard fixed bugs.
 * @drart made and helped test some examples.
 * @egasimus added support for 64-bit integers.
 * @heisters contributed fixes for broadcast and multicast UDP on Node.js and improved time tag support.
 * @tambien fixed error handling bugs in the transports layer.
 * @janslow added support for passing remote information to all Port data events.

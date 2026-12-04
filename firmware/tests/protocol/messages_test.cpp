#include <array>

#include "hsn/protocol/messages.hpp"
#include "hsn/protocol/setup.hpp"
#include "support.hpp"

namespace hsn::test {
namespace {

using protocol::Error;
using protocol::MutableByteView;

TEST_CASE("every message encodes whole or reports a small buffer without writing past it") {
  protocol::for_each_type<protocol::Messages>([](auto tag) {
    using Message = typename decltype(tag)::type;
    INFO("message type " << int{Message::type});
    Arena arena;
    const Message message = sample_message<Message>(arena);
    Bytes full(protocol::kMaxLinkPacketSize);
    const auto size =
        protocol::encode_plaintext(message, MutableByteView(full.data(), full.size()));
    REQUIRE_MESSAGE(size.ok(), error_name(size.error()));
    full.resize(size.value());
    CHECK(full[0] == Message::type);
    for (std::size_t room = 0; room < full.size(); ++room) {
      Bytes buffer(full.size(), 0xEE);
      const auto result = protocol::encode_plaintext(message, MutableByteView(buffer.data(), room));
      CHECK(result.error() == Error::buffer_too_small);
      for (std::size_t i = room; i < buffer.size(); ++i) {
        CHECK(buffer[i] == 0xEE);
      }
    }
    // The encoded body decodes back to the same fields.
    Message decoded{};
    REQUIRE(protocol::decode_body(view(full).subspan(1), decoded) == Error::none);
    CHECK(to_json(decoded) == to_json(message));
  });
}

TEST_CASE("every body shorter than its fields is truncated, and leaves the output alone") {
  protocol::for_each_type<protocol::Messages>([](auto tag) {
    using Message = typename decltype(tag)::type;
    INFO("message type " << int{Message::type});
    Arena arena;
    Message message = sample_message<Message>(arena);
    Bytes full(protocol::kMaxLinkPacketSize);
    const auto size =
        protocol::encode_plaintext(message, MutableByteView(full.data(), full.size()));
    REQUIRE(size.ok());
    const protocol::ByteView body = view(full).subspan(1, size.value() - 1);
    // A body that ends where its appended fields start is an older sender's (section 11).
    const std::size_t older = older_body_size(message);
    const json before = to_json(message);
    for (std::size_t length = 0; length < body.size(); ++length) {
      INFO("length " << length);
      if (length == older) {
        Message decoded = message;
        CHECK(protocol::decode_body(body.first(length), decoded) == Error::none);
        continue;
      }
      CHECK(protocol::decode_body(body.first(length), message) == Error::truncated);
      CHECK(to_json(message) == before);
    }
  });
}

TEST_CASE("Started's image fields are appended: absent in an older body, whole or truncated") {
  protocol::Started started{};
  started.role = protocol::Role::sensor;
  std::array<std::uint8_t, 13> out{};
  // Absent: the 8-byte body of every Started before updates.
  auto size = protocol::encode_plaintext(started, out);
  REQUIRE(size.ok());
  CHECK(size.value() == 9);
  // Present: 12 bytes.
  started.image.present = true;
  started.image.fields.flags.on_trial = true;
  size = protocol::encode_plaintext(started, out);
  REQUIRE(size.ok());
  CHECK(size.value() == 13);
  protocol::Started decoded{};
  REQUIRE(protocol::decode_body(protocol::ByteView(out).subspan(1, 12), decoded) == Error::none);
  CHECK(decoded.image.present);
  CHECK(decoded.image.fields.flags.on_trial);
  REQUIRE(protocol::decode_body(protocol::ByteView(out).subspan(1, 8), decoded) == Error::none);
  CHECK_FALSE(decoded.image.present);
  CHECK_FALSE(decoded.image.fields.flags.on_trial);
  for (const std::size_t length : {9u, 10u, 11u}) {
    CHECK(protocol::decode_body(protocol::ByteView(out).subspan(1, length), decoded) ==
          Error::truncated);
  }
}

TEST_CASE("unknown message types are refused and never visited") {
  bool visited = false;
  const auto visit = [&](const auto&) { visited = true; };
  int known = 0;
  for (int type = 0; type < 256; ++type) {
    const auto byte = static_cast<std::uint8_t>(type);
    if (protocol::is_known_message_type(byte)) {
      known += 1;
      continue;
    }
    CHECK(protocol::decode_message(byte, protocol::ByteView(), visit) == Error::unknown_type);
  }
  // Version 1's nineteen, four update and key-change types, Removed and Wi-Fi details.
  CHECK(known == 25);
  CHECK_FALSE(visited);
}

TEST_CASE("Removed is type 0x85 and requires an empty body") {
  std::array<std::uint8_t, 2> plain{};
  const auto size = protocol::encode_plaintext(protocol::Removed{}, MutableByteView(plain));
  REQUIRE(size.ok());
  CHECK(size.value() == 1);
  CHECK(plain[0] == 0x85);
  protocol::Removed removed;
  CHECK(protocol::decode_body({}, removed) == Error::none);
  CHECK(protocol::decode_body(protocol::ByteView(plain).subspan(1), removed) == Error::bad_length);
}

TEST_CASE("Wi-Fi details are type 0x86 with bounded byte fields and a nonzero version") {
  const Bytes name(32, 0x6E);
  const Bytes password(64, 0x70);
  const protocol::WifiDetails details{255, {view(name)}, {view(password)}};
  Bytes wire(100);
  const auto encoded =
      protocol::encode_plaintext(details, MutableByteView(wire.data(), wire.size()));
  REQUIRE(encoded.ok());
  CHECK(encoded.value() == 100);
  CHECK(wire[0] == 0x86);
  CHECK(wire[1] == 255);
  CHECK(wire[2] == 32);
  CHECK(wire[35] == 64);
  protocol::WifiDetails decoded;
  REQUIRE(protocol::decode_body(view(wire).subspan(1), decoded) == Error::none);
  CHECK(decoded.version == 255);
  CHECK(to_hex(decoded.name.bytes) == to_hex(view(name)));
  CHECK(to_hex(decoded.password.bytes) == to_hex(view(password)));

  const Bytes open_network{1, 1, 0x6E, 0};
  REQUIRE(protocol::decode_body(view(open_network), decoded) == Error::none);
  CHECK(decoded.password.bytes.empty());
  const auto before = to_json(decoded);
  CHECK(protocol::decode_body(view(Bytes{0, 1, 0x6E, 0}), decoded) == Error::bad_value);
  CHECK(protocol::decode_body(view(Bytes{1, 0, 0}), decoded) == Error::bad_length);
  CHECK(protocol::decode_body(view(Bytes{1, 33}), decoded) == Error::bad_length);
  CHECK(protocol::decode_body(view(Bytes{1, 1, 0x6E, 65}), decoded) == Error::bad_length);
  CHECK(protocol::decode_body(view(Bytes{1, 1, 0x6E, 1}), decoded) == Error::truncated);
  CHECK(to_json(decoded) == before);
}

TEST_CASE("Wi-Fi report extensions use the documented last offsets") {
  protocol::Started started;
  started.image.present = true;
  started.image.fields.wifi_version = {true, 11};
  protocol::UpdateQuery query;
  query.wifi_version = {true, 12};
  protocol::SirenReport report;
  report.wifi = {true, {13, 14}};
  protocol::Hello hello;
  hello.wifi = {true, {15, 16}};
  const auto check_suffix = [](const auto& message, std::size_t offset, const Bytes& expected) {
    std::array<std::uint8_t, 32> buffer{};
    const auto encoded = protocol::encode_plaintext(message, buffer);
    REQUIRE(encoded.ok());
    REQUIRE(encoded.value() == offset + 1 + expected.size());
    const auto suffix = protocol::ByteView(buffer).subspan(offset + 1, expected.size());
    CHECK(Bytes(suffix.begin(), suffix.end()) == expected);
    std::decay_t<decltype(message)> decoded;
    REQUIRE(protocol::decode_body(protocol::ByteView(buffer).subspan(1, encoded.value() - 1),
                                  decoded) == Error::none);
    CHECK(to_json(decoded) == to_json(message));
  };
  check_suffix(started, 12, Bytes{11});
  check_suffix(query, 15, Bytes{12});
  check_suffix(report, 10, Bytes{13, 14});
  check_suffix(hello, 12, Bytes{15, 16});
}

TEST_CASE("a reply built without the move fields announces no move") {
  const protocol::Reply reply{};
  CHECK(reply.next_site_channel == protocol::kStaysAsItIs);
  CHECK(reply.next_send_data_rate == protocol::kStaysAsItIs);
  std::array<std::uint8_t, 15> out{};
  const auto size = protocol::encode_plaintext(reply, out);
  REQUIRE(size.ok());
  CHECK(size.value() == 15);
  CHECK(out[13] == 0xFF);
  CHECK(out[14] == 0xFF);
  // The body before D115 was 12 bytes; it is now too short.
  protocol::Reply decoded{};
  CHECK(protocol::decode_body(protocol::ByteView(out).subspan(1, 12), decoded) == Error::truncated);
}

TEST_CASE("flags write unnamed bits as zero and ignore them when read") {
  protocol::Reply reply{};
  reply.flags = {true, true, true};
  std::array<std::uint8_t, 16> out{};
  REQUIRE(protocol::encode_plaintext(reply, out).ok());
  CHECK(out[2] == 0x07);
  std::array<std::uint8_t, 14> body{};
  body[1] = 0xF8;
  REQUIRE(protocol::decode_body(protocol::ByteView(body), reply) == Error::none);
  CHECK(to_json(reply.flags) ==
        json{{"armed", false}, {"countdownStarted", false}, {"updateAvailable", false}});
}

TEST_CASE("the sensor status flags name all eight bits, bit 7 listening at the sending rate") {
  protocol::Heartbeat heartbeat{};
  heartbeat.flags = {true, true, true, true, true, true, true, true};
  std::array<std::uint8_t, 8> out{};
  REQUIRE(protocol::encode_plaintext(heartbeat, out).ok());
  CHECK(out[2] == 0xFF);
  const std::array<std::uint8_t, 7> body{0, 0x80, 0, 0, 0, 0, 0};
  REQUIRE(protocol::decode_body(protocol::ByteView(body), heartbeat) == Error::none);
  CHECK(to_json(heartbeat.flags) == json{{"doorOpen", false},
                                         {"coverOpen", false},
                                         {"usbPower", false},
                                         {"charging", false},
                                         {"replyWanted", false},
                                         {"localAlarmSounded", false},
                                         {"buzzing", false},
                                         {"listeningAtSendRate", true}});
}

TEST_CASE("carried packets must be 18 to 255 bytes on encode too") {
  Arena arena;
  protocol::TransmitRequest request = sample_message<protocol::TransmitRequest>(arena);
  Bytes out(protocol::kMaxLinkPacketSize);
  const MutableByteView out_view(out.data(), out.size());
  request.packet.bytes = arena.keep(Bytes(17, 1));
  CHECK(protocol::encode_plaintext(request, out_view).error() == Error::truncated);
  request.packet.bytes = arena.keep(Bytes(256, 1));
  CHECK(protocol::encode_plaintext(request, out_view).error() == Error::too_long);
  request.packet.bytes = arena.keep(Bytes(255, 1));
  CHECK(protocol::encode_plaintext(request, out_view).ok());
}

TEST_CASE("the log entries writer appends whole entries") {
  Arena arena;
  protocol::LogEntry entry{};
  entry.text.bytes = arena.keep(Bytes(protocol::kMaxLogTextSize, 'x'));
  // Type byte, then one 72-byte entry.
  Bytes buffer(1 + 72 + 10, 0xEE);
  protocol::LogEntriesWriter writer(MutableByteView(buffer.data(), buffer.size()));
  CHECK(writer.finish().error() == Error::truncated);
  CHECK(writer.entries().encoded().empty());
  REQUIRE(writer.append(entry) == Error::none);
  CHECK(writer.append(entry) == Error::buffer_too_small);
  REQUIRE(writer.finish().ok());
  CHECK(writer.finish().value() == 73);
  entry.text.bytes = arena.keep(Bytes(protocol::kMaxLogTextSize + 1, 'x'));
  CHECK(writer.append(entry) == Error::bad_length);
  entry.text.bytes = arena.keep(Bytes(2, 'y'));
  REQUIRE(writer.append(entry) == Error::none);
  CHECK(writer.finish().value() == 83);
  CHECK(buffer[0] == protocol::message_type::log_entries);

  protocol::LogEntryReader reader(writer.entries());
  protocol::LogEntry read{};
  REQUIRE(reader.next(read));
  CHECK(read.text.bytes.size() == protocol::kMaxLogTextSize);
  REQUIRE(reader.next(read));
  CHECK(read.text.bytes.size() == 2);
  CHECK_FALSE(reader.next(read));

  protocol::LogEntries empty{};
  Bytes out(16);
  CHECK(protocol::encode_plaintext(empty, MutableByteView(out.data(), out.size())).error() ==
        Error::truncated);
  protocol::LogEntriesWriter no_room{MutableByteView()};
  CHECK(no_room.append(entry) == Error::buffer_too_small);
}

TEST_CASE("setup messages: booleans, lengths and buffers") {
  Arena arena;
  protocol::Identity identity{};
  std::array<std::uint8_t, 22> bytes{};
  REQUIRE(protocol::encode_setup(identity, bytes).ok());
  CHECK(protocol::encode_setup(identity, MutableByteView(bytes.data(), 21)).error() ==
        Error::buffer_too_small);
  bytes[21] = 2;  // development build
  CHECK(protocol::decode_setup(protocol::ByteView(bytes), [](const auto&) {}) == Error::bad_value);

  protocol::PairingData pairing{};
  Bytes out(256);
  const MutableByteView out_view(out.data(), out.size());
  CHECK(protocol::encode_pairing_data(pairing, out_view).error() == Error::bad_address);
  pairing.address = 0xFFFFFFFFu;
  CHECK(protocol::encode_pairing_data(pairing, out_view).error() == Error::bad_address);
  pairing.address = 1;
  pairing.wifi_name.bytes = arena.keep(Bytes(protocol::kMaxWifiNameSize + 1, 'n'));
  CHECK(protocol::encode_pairing_data(pairing, out_view).error() == Error::bad_length);
  pairing.wifi_name.bytes = arena.keep(Bytes(protocol::kMaxWifiNameSize, 'n'));
  pairing.wifi_password.bytes = arena.keep(Bytes(protocol::kMaxWifiPasswordSize, 'p'));
  const auto size = protocol::encode_pairing_data(pairing, out_view);
  REQUIRE(size.ok());
  CHECK(size.value() == 1 + 4 + 16 + 8 + 64 + 1 + 1 + 1 + 32 + 1 + 64);
  CHECK(out[0] == protocol::kPairingFormatVersion);
  protocol::PairingData decoded{};
  REQUIRE(protocol::decode_pairing_data(view(out).first(size.value()), decoded) == Error::none);
  CHECK(to_json(decoded) == to_json(pairing));
  protocol::Provision provision{};
  provision.pairing = pairing;
  Bytes message(256);
  const auto message_size =
      protocol::encode_setup(provision, MutableByteView(message.data(), message.size()));
  REQUIRE(message_size.ok());
  CHECK(message_size.value() == 2 + size.value());
}

}  // namespace
}  // namespace hsn::test

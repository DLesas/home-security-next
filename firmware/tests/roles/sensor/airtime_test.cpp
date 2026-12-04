// Airtime past the legal hour (protocol section 2, "Airtime budgets"; D111, LR5): urgent reports
// still go once the device has used its whole hour, each after a gap of nine times its airtime
// since the last transmission, and each is logged. Logs stay inside four fifths of the hour;
// heartbeats use a slower cadence when they cannot fit that allowance. A chattering door can
// then take at most a tenth of the channel.

#include <algorithm>
#include <cstdint>
#include <optional>
#include <vector>

#include "hsn/device/services/radio_plan.hpp"
#include "sensor_bench.hpp"

namespace hsn::test::sensor {
namespace {

/** A site that allows DR5, DR2 and DR0. */
host::HubOptions slow_site() {
  host::HubOptions options;
  options.allowed_data_rate_mask = 0x25;
  return options;
}

/** The legal hour on the site channel (§2), and the part regular traffic may use. */
constexpr device::Duration kLegalHour = seconds(36);
constexpr device::Duration kRoutineHour = milliseconds(28800);

/** The D111 gap's factor (§2). */
constexpr std::int64_t kGapFactor = 9;

/** The device's exact airtime in the hour before `until`. */
device::Duration hour_before(const std::vector<Record>& sent, Instant until) {
  device::Duration total{};
  const Instant from = until + (Instant{} - (Instant{} + seconds(3600)));
  for (const Record& record : sent) {
    if (record.until <= from || record.from >= until) {
      continue;
    }
    const Instant start = record.from < from ? from : record.from;
    const Instant end = record.until < until ? record.until : until;
    total = total + (end - start);
  }
  return total;
}

/** Checks the routine allowance and that any heartbeat past it left at least five minutes. */
void check_routine_inside(host::SimDevice& door) {
  const auto all = sent(door);
  std::optional<Instant> last_heartbeat;
  for (const Record& record : all) {
    if (record.label.type != type::heartbeat && record.label.type != type::log_entries) {
      continue;
    }
    const auto used = hour_before(all, record.from) + (record.until - record.from);
    if (record.label.type == type::log_entries) {
      INFO("log packet at " << record.from);
      CHECK(used <= kRoutineHour);
    } else if (record.label.type == type::heartbeat) {
      if (used > kRoutineHour && last_heartbeat.has_value()) {
        INFO("heartbeat at " << record.from);
        CHECK(record.from - *last_heartbeat >= seconds(300));
      }
      last_heartbeat = record.until;
    }
  }
}

TEST_CASE(
    "Heartbeat airtime floor keeps the configured cadence or five minutes, whichever is longer") {
  std::uint8_t units = 1;
  auto debit = seconds(30);
  auto gap = seconds(300);
  SUBCASE("15-second interval, less than a fifth left") {}
  SUBCASE("10-minute interval, less than a fifth left") {
    units = 40;
    gap = seconds(600);
  }
  SUBCASE("whole hour used, including the nine-airtime gap") {
    debit = kLegalHour;
  }
  SUBCASE("routine airtime available") {
    debit = seconds(28);
    gap = seconds(15);
  }

  Bench bench;
  host::SensorConfig settings;
  settings.heartbeat_interval_units = units;
  settings.link_check_every = 255;
  host::SimDevice& door = bench.add("door", settings);
  door.set_input(Input::external_power, true, at_s(2));
  bench.run_to(3);
  bench.sim.run_until(retained_state(door).heartbeat_planned + seconds(2));
  const auto first = sent(door, type::heartbeat);
  REQUIRE(first.size() == 1);
  REQUIRE(door.services() != nullptr);
  door.services()->airtime.record(device::Band::g1, door.local_now(), debit);
  if (debit > kRoutineHour) {
    door.services()->log.add(door.local_now(), device::LogLevel::warning,
                             roles::sensor::sensor_log::low_battery, "test log entry");
  }

  const Instant floor = first[0].until + gap;
  if (debit == kLegalHour) {
    // A recent transmission ends just before the heartbeat's floor is reached.
    const auto last_end = floor + milliseconds(-100);
    bench.sim.schedule(last_end, [&] {
      door.services()->airtime.record(device::Band::g1, door.local_now(), milliseconds(1));
    });
  }
  bench.sim.run_until(floor + gap + (units == 40 ? seconds(65) : seconds(4)));
  INFO(door.records().kind(RecordKind::transmission).dump());
  const auto beats = sent(door, type::heartbeat);
  REQUIRE(beats.size() == 3);
  const auto decoded = received<protocol::Heartbeat>(bench, "door");
  REQUIRE(decoded.size() == beats.size());
  if (debit == seconds(28)) {
    for (std::size_t i = 1; i < beats.size(); ++i) {
      CHECK(beats[i].from - beats[i - 1].from >= seconds(13));
      CHECK(beats[i].from - beats[i - 1].from <= seconds(17));
      CHECK_FALSE(decoded[i].flags.reply_wanted);
    }
    return;
  }
  for (std::size_t i = 1; i < beats.size(); ++i) {
    CHECK(beats[i].from - beats[i - 1].until >= gap);
    CHECK(beats[i].from - beats[i - 1].until <=
          gap + (i == 1 && units == 40 ? seconds(60) : seconds(1)));
    CHECK(decoded[i].flags.reply_wanted);
    CHECK(door.records()
              .kind(RecordKind::reception)
              .type(type::reply)
              .between(beats[i].until, beats[i].until + seconds(2))
              .count() == 1);
  }
  CHECK(sent(door, type::log_entries).empty());
  if (debit == kLegalHour) {
    const auto airtime = beats[1].until - beats[1].from;
    CHECK(beats[1].from >= floor + milliseconds(-99) + device::Duration{kGapFactor * airtime.us});
    CHECK(logged(door, device::log_code::airtime_past_limit));
  }
}

/**
 * The legal hour used up by door activity while disarmed, then an armed opening: at DR2 a report
 * takes 0.41 s and the hour holds about 87; at DR0 1.48 s and about 24.
 */
void past_the_hour(std::uint8_t rate, int changes, double every) {
  Bench bench(slow_site());
  host::SensorConfig settings;
  settings.send_data_rate = rate;
  settings.reply_data_rate = rate;
  host::SimDevice& door = bench.add("door", settings);
  const double first = 20;
  for (int i = 0; i < changes; ++i) {
    door.set_input(Input::door, i % 2 == 0, at_s(first + every * i));
  }
  const double last = first + every * (changes - 1);
  // Its last closing may still be waiting for airtime: armed when the hub hears it (D114).
  bench.sim.schedule(at_s(last + 0.5), [&]() { bench.hub.arm(host::OpenDoors::arm_when_closed); });
  door.set_input(Input::door, true, at_s(last + 1));
  bench.run_to(last + 30);
  CHECK(logged(door, device::log_code::airtime_past_limit));
  bench.run_to(last + 3 * 3600);
  INFO(bench.hub.dump());
  const auto all = sent(door);
  const auto reports = sent(door, type::door_changed);
  REQUIRE(reports.size() == static_cast<std::size_t>(changes + 1));
  // The legal hour was used up: urgent traffic went past it (D111).
  CHECK(door.records().kind(RecordKind::transmission).busiest_hour() > kLegalHour);
  // The opening's report goes the moment the gap after the last transmission ends, after its
  // channel check: the sensor waited in light sleep.
  const Record& opening = reports.back();
  const Record& before = all[static_cast<std::size_t>(
      std::find_if(all.begin(), all.end(),
                   [&](const Record& record) { return record.from == opening.from; }) -
      all.begin() - 1)];
  const device::Duration air = opening.until - opening.from;
  const device::Duration check = device::cad_duration(rate).value();
  CHECK(opening.data_rate == rate);
  CHECK(opening.from == before.until + device::Duration{kGapFactor * air.us} + check);
  CHECK(door.records().kind(RecordKind::deep_sleep).between(at_s(last + 1), opening.from).count() ==
        0);
  // The hub's countdown starts, and the buzzer sounds.
  CHECK(bench.hub.decisions(HubAction::countdown_started, "door").size() == 1);
  const auto countdown = sound_times(door, Sound::countdown);
  REQUIRE(countdown.size() == 1);
  CHECK(countdown[0] > opening.until);
  CHECK(countdown[0] < opening.until + seconds(4));
  // The reports beyond the hour were logged and eventually reached the hub. Later heartbeats
  // beyond the hour can add more entries of their own.
  const auto past = bench.hub.log_entries_from("door");
  std::size_t logged_past = 0;
  for (const host::HubLogEntry& entry : past) {
    if (entry.code == device::log_code::airtime_past_limit) {
      ++logged_past;
    }
  }
  CHECK(logged_past >= 1);
  // Logs stayed inside the regular allowance and heartbeats slowed while it was full.
  check_routine_inside(door);
  CHECK(door.records()
            .kind(RecordKind::transmission)
            .type(type::heartbeat)
            .between(at_s(last + 3600), at_s(last + 3 * 3600))
            .count() >= 10);
  const bool skip_recorded =
      logged(door, roles::sensor::sensor_log::routine_skipped) ||
      !sensor_logs(bench, "door", roles::sensor::sensor_log::routine_skipped).empty();
  CHECK(skip_recorded);
}

TEST_CASE(
    "D111, section 2: past the legal hour at DR2, an armed opening still goes after the "
    "gap, the countdown starts, and it is logged; regular traffic waits") {
  past_the_hour(2, 120, 10);
}

TEST_CASE("D111, section 2: past the legal hour at DR0, the same, with the 13 s gap") {
  // Leave room for both D111 gaps if a heartbeat also goes between changes.
  past_the_hour(0, 40, 36);
}

TEST_CASE("D111: after waiting for the gap, the sensor sleeps deep again between later retries") {
  Bench bench(slow_site());
  host::SensorConfig settings;
  settings.send_data_rate = 2;
  settings.reply_data_rate = 2;
  host::SimDevice& door = bench.add("door", settings);
  for (int i = 0; i < 120; ++i) {
    door.set_input(Input::door, i % 2 == 0, at_s(20 + 10 * i));
  }
  const double last = 20 + 10 * 119;
  // Disarmed, and the hub out of reach for the next opening: its first try waits for the gap,
  // then the retries run unanswered.
  bench.sim.schedule(at_s(last + 0.8),
                     [&]() { bench.sim.medium().cut(door.station(), bench.hub.station()); });
  door.set_input(Input::door, true, at_s(last + 1));
  bench.run_to(last + 400);
  const auto tries = sent(door, type::door_changed);
  REQUIRE(tries.size() >= 120 + 6);
  // The opening's first try waited for the gap in light sleep.
  CHECK(door.records()
            .kind(RecordKind::deep_sleep)
            .between(at_s(last + 1), tries[120].from)
            .count() == 0);
  // Between the minute-apart retries (from the fourth on), it sleeps deep.
  CHECK(door.records()
            .kind(RecordKind::deep_sleep)
            .between(tries[124].until, tries[125].from)
            .count() == 1);
}

TEST_CASE(
    "D111: a door chattering every 2 s for an hour at DR0 takes at most a tenth of the "
    "channel, every report carries the newest state, and the sensor settles afterwards") {
  Bench bench(slow_site());
  host::SensorConfig settings;
  settings.send_data_rate = 0;
  settings.reply_data_rate = 0;
  host::SimDevice& door = bench.add("door", settings);
  const double start = 20;
  const int changes = 1800;
  for (int i = 0; i < changes; ++i) {
    door.set_input(Input::door, i % 2 == 0, at_s(start + 2.0 * i));
  }
  const double stop = start + 2.0 * changes;
  bench.run_to(stop + 2 * 3600);
  const auto all = sent(door);
  // Past the legal hour the gap holds it to a tenth of the time; an hour that also holds the
  // legal 36 s before it reaches about 36 s + a tenth of the rest: 384 s here (10.7%).
  const device::Duration busiest = door.records().kind(RecordKind::transmission).busiest_hour();
  CHECK(busiest <= kLegalHour + device::Duration{(seconds(3600) - kLegalHour).us / 10});
  // Past the legal hour, every packet left the gap after the one before.
  std::size_t gapped = 0;
  for (std::size_t i = 1; i < all.size(); ++i) {
    const device::Duration air = all[i].until - all[i].from;
    if (hour_before(all, all[i].from) + air > kLegalHour) {
      INFO("packet at " << all[i].from);
      CHECK(all[i].from - all[i - 1].until >= device::Duration{kGapFactor * air.us});
      ++gapped;
    }
  }
  CHECK(gapped > 100);
  // The packets past the legal hour, on their own, fill at most a tenth of any hour.
  std::vector<Record> past;
  for (std::size_t i = 0; i < all.size(); ++i) {
    if (hour_before(all, all[i].from) + (all[i].until - all[i].from) > kLegalHour) {
      past.push_back(all[i]);
    }
  }
  for (const Record& record : past) {
    CHECK(hour_before(past, record.until) <= seconds(360));
  }
  // Every report carries the newest state and change count at the moment it was sealed, which
  // is its channel check's start.
  const auto inputs = door.records().kind(RecordKind::input).records();
  const auto heard = received<protocol::DoorChanged>(bench, "door");
  const auto reports = sent(door, type::door_changed);
  REQUIRE(heard.size() == reports.size());
  const device::Duration check = device::cad_duration(0).value();
  for (std::size_t k = 0; k < reports.size(); ++k) {
    const Instant sealed = reports[k].from + (Instant{} - (Instant{} + check));
    std::size_t before = 0;
    for (const Record& input : inputs) {
      before += input.at < sealed ? 1u : 0u;
    }
    INFO("report " << k << " at " << reports[k].from);
    CHECK(heard[k].door_change_count == static_cast<std::uint8_t>(before));
    CHECK(heard[k].flags.door_open == (before % 2 == 1));
  }
  // The last report gave the final state.
  CHECK(heard.back().door_change_count == static_cast<std::uint8_t>(changes));
  CHECK_FALSE(heard.back().flags.door_open);
  // Afterwards: deep sleep and heartbeats again, and never a fatal restart.
  CHECK(door.records().kind(RecordKind::deep_sleep).between(at_s(stop), at_s(stop + 600)).count() >=
        1);
  CHECK(door.records()
            .kind(RecordKind::transmission)
            .type(type::heartbeat)
            .between(at_s(stop + 3600), at_s(stop + 2 * 3600))
            .count() >= 10);
  check_routine_inside(door);
  check_sleep_discipline(door);
}

}  // namespace
}  // namespace hsn::test::sensor

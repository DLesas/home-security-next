// Real firmware on the virtual radio, with the production hub in lockstep.
#include "system_site.hpp"

namespace hsn::test::system {

TEST_CASE("a real sensor accepts Removed at its heartbeat and goes quiet") {
  SystemSite site;
  site.gateway("gateway");
  host::SensorConfig settings;
  settings.heartbeat_interval_units = 2;
  settings.link_check_every = 1;
  auto& sensor = site.sensor("front", settings);
  site.run_until(at_s(120));
  const auto removed_at = site.sim.now();
  // The test hub entry point maps this to the standard deviceRemove command.
  const auto reply = site.hub.operation_reply("hub.info", json::Value::object());
  REQUIRE(reply.at("ok").as_bool());
  site.run_until(removed_at + seconds(150));

  const auto reception = heard(sensor, protocol::message_type::removed);
  REQUIRE(reception.size() == 1);
  const auto beats = sensor.records()
                         .kind(RecordKind::transmission)
                         .type(type::heartbeat)
                         .between(removed_at, reception.front().at)
                         .records();
  REQUIRE(beats.size() == 1);
  CHECK(reception.front().from >= beats.front().until + milliseconds(980));
  CHECK(reception.front().from <= beats.front().until + milliseconds(1050));
  CHECK(sensor.records()
            .kind(RecordKind::transmission)
            .where([&](const Record& record) { return record.at > reception.front().at; })
            .count() == 0);

  const auto told = site.hub.decisions_named("device_told_removed");
  REQUIRE(told.size() == 1);
  CHECK(told.front().at >= reception.front().at + seconds(59));
  CHECK(site.hub.decisions_named("device_removal_unconfirmed").empty());
  site.hub.stop();
  REQUIRE_FALSE(site.hub.run_stats().empty());
  CHECK(site.hub.run_stats().back().at("retiredSensorsWithKey").as_int() == 0);
  CHECK(site.hub.run_stats().back().at("retiredSensors").as_int() == 1);
}

}  // namespace hsn::test::system

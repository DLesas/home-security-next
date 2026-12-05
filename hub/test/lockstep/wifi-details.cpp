// The real sensor, siren and gateway receiving D151 details from the production
// hub.
#include "update_site.hpp"

#include "hsn/host/simulation_error.hpp"

namespace hsn::test::system {
namespace {

/** Reports simulator failures through doctest's error output. */
REGISTER_EXCEPTION_TRANSLATOR(const host::SimulationError &error) {
  return error.what();
}

/** Changes the test site's Wi-Fi with the normal console operation. */
void change_wifi(SystemSite &site) {
  const auto reply =
      site.hub.operation_reply("hub.info", json::Value::object());
  REQUIRE(reply.at("ok").as_bool());
}

/** Returns the audit times of a packet whose recorded body matches the
 * predicate. */
template <typename Predicate>
std::vector<Instant> packet_times(const SystemSite &site, const char *direction,
                                  std::uint8_t type, Predicate matches) {
  std::vector<Instant> times;
  for (const auto &[at, record] : site.hub.records()) {
    if (record.at("kind").as_string() != direction) {
      continue;
    }
    const auto &row = record.at("row");
    if (row.at("type").as_int() == type && matches(row)) {
      times.push_back(at);
    }
  }
  return times;
}

/** Checks a receive record whose Wi-Fi version is the final body byte. */
bool reports_version(const json::Value &row, const std::string &suffix) {
  const std::string body = row.at("body").as_string();
  return body.size() >= suffix.size() &&
         body.compare(body.size() - suffix.size(), suffix.size(), suffix) == 0;
}

TEST_CASE(
    "a real sensor stores Wi-Fi details before receiving its firmware offer") {
  SystemSite site;
  site.gateway("gateway");
  host::SensorConfig settings;
  settings.heartbeat_interval_units = 2;
  settings.link_check_every = 1;
  auto &sensor = site.sensor("front", settings);
  site.run_until(at_s(60));
  change_wifi(site);
  const auto &image = site.hub.add_own_build(
      host::make_test_image(kNewVersion, 60000), kNewVersion);
  site.hub.rollout_start(image.id, {"front"}, {"front"});
  site.run_until(at_s(180));

  const auto first_query =
      packet_times(site, "rx", protocol::message_type::update_query,
                   [](const auto &row) { return reports_version(row, "01"); });
  const auto next_query =
      packet_times(site, "rx", protocol::message_type::update_query,
                   [](const auto &row) { return reports_version(row, "02"); });
  const auto details = heard(sensor, protocol::message_type::wifi_details);
  const auto offers = heard(sensor, protocol::message_type::update_offer);
  REQUIRE_FALSE(first_query.empty());
  REQUIRE_FALSE(next_query.empty());
  REQUIRE(details.size() == 1);
  REQUIRE_FALSE(offers.empty());
  CHECK(first_query.front() < details.front().at);
  CHECK(details.front().at < next_query.front());
  CHECK(next_query.front() < offers.front().at);
}

TEST_CASE("a real siren takes changed Wi-Fi details and reports holding them") {
  SystemSite site;
  site.gateway("gateway");
  site.siren("hall");
  site.run_until(at_s(60));
  change_wifi(site);
  site.run_until(at_s(105));

  const auto sends = packet_times(
      site, "tx", protocol::message_type::wifi_details,
      [](const auto &row) { return row.at("body").as_string() == "02"; });
  const auto reports = packet_times(
      site, "rx", protocol::message_type::siren_report,
      [](const auto &row) { return reports_version(row, "0200"); });
  REQUIRE(sends.size() >= 2);
  REQUIRE_FALSE(reports.empty());
  CHECK(sends.front() < reports.front());
}

TEST_CASE("a real connected gateway takes changed Wi-Fi details and reconnects "
          "with their version") {
  SystemSite site;
  site.gateway("gateway");
  site.run_until(at_s(60));
  change_wifi(site);
  site.run_until(at_s(105));

  const auto sends = packet_times(
      site, "tx", protocol::message_type::wifi_details,
      [](const auto &row) { return row.at("body").as_string() == "02"; });
  const auto hellos = packet_times(
      site, "rx", protocol::message_type::hello,
      [](const auto &row) { return reports_version(row, "0200"); });
  REQUIRE_FALSE(sends.empty());
  REQUIRE_FALSE(hellos.empty());
  CHECK(sends.front() < hellos.front());
}

} // namespace
} // namespace hsn::test::system

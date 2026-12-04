#include "hsn/device/services/setup.hpp"

#include <type_traits>

namespace hsn::device {
namespace {

using protocol::ByteView;
using protocol::MutableByteView;

constexpr std::uint8_t kWifiTrialRecordVersion = 1;
constexpr Duration kWifiTrialTime = seconds(120);

std::array<std::uint8_t, 4> le_bytes(std::uint32_t value) {
  return {static_cast<std::uint8_t>(value & 0xFFu), static_cast<std::uint8_t>((value >> 8) & 0xFFu),
          static_cast<std::uint8_t>((value >> 16) & 0xFFu),
          static_cast<std::uint8_t>((value >> 24) & 0xFFu)};
}

template <std::size_t N>
void copy_view(ByteView from, std::array<std::uint8_t, N>& to, std::uint8_t& size) {
  const std::size_t count = from.size() < N ? from.size() : N;
  for (std::size_t i = 0; i < count; ++i) {
    to[i] = from[i];
  }
  size = static_cast<std::uint8_t>(count);
}

}  // namespace

PairingRecord PairingRecord::from(const protocol::PairingData& pairing) {
  PairingRecord record;
  record.address = pairing.address;
  record.key = pairing.key;
  record.hub_identity = pairing.hub_identity;
  record.firmware_signing_key = pairing.firmware_signing_key;
  record.site_channel = pairing.site_channel;
  record.allowed_data_rate_mask = pairing.allowed_data_rate_mask;
  copy_view(pairing.wifi_name.bytes, record.wifi_name, record.wifi_name_size);
  copy_view(pairing.wifi_password.bytes, record.wifi_password, record.wifi_password_size);
  record.wifi_version = pairing.wifi_version.fields;
  return record;
}

std::uint8_t PairingRecord::held_wifi_version() const {
  if (wifi_name_size == 0) {
    return 0;
  }
  return wifi_version == 0 ? 1 : wifi_version;
}

LinkTarget PairingRecord::link_target() const {
  LinkTarget target;
  target.hub = hub_identity;
  target.wifi_name = ByteView(wifi_name.data(), wifi_name_size);
  target.wifi_password = ByteView(wifi_password.data(), wifi_password_size);
  return target;
}

protocol::CounterStep counter_step(std::uint8_t role) {
  return role == protocol::Role::sensor || role == 0 ? protocol::CounterStep::sensor
                                                     : protocol::CounterStep::siren_or_gateway;
}

std::uint8_t stored_role(Storage& storage) {
  Record<RoleRecord> role(storage, StoreKey::role, kRoleRecordVersion, RoleRecord{});
  return role.load() == HalError::none ? role.get().role : 0;
}

SetupService::SetupService(Storage& storage, const BuildInfo& build)
    : storage_(storage),
      build_(build),
      role_(storage, StoreKey::role, kRoleRecordVersion, RoleRecord{}),
      pairing_(storage, StoreKey::pairing, kPairingRecordVersion, PairingRecord{}),
      wifi_trial_(storage, StoreKey::wifi_trial, kWifiTrialRecordVersion, WifiTrialRecord{}) {}

HalError SetupService::load() {
  const HalError role_error = role_.load();
  const HalError pairing_error = pairing_.load();
  const HalError trial_error = wifi_trial_.load();
  wifi_trial_deadline_ = Instant::never();
  if (role_error != HalError::none && role_error != HalError::not_found) {
    return role_error;
  }
  if (pairing_error != HalError::none && pairing_error != HalError::not_found) {
    return pairing_error;
  }
  return trial_error == HalError::not_found ? HalError::none : trial_error;
}

bool SetupService::current_wifi_trial() const {
  const auto& trial = wifi_trial_.get();
  const auto held = pairing().held_wifi_version();
  return trial.version != 0 && trial.version != held && trial.base_version == held;
}

protocol::WifiVersions SetupService::wifi_versions() const {
  const auto& trial = wifi_trial_.get();
  return {pairing().held_wifi_version(),
          current_wifi_trial() && trial.name_size == 0 ? trial.version : std::uint8_t{0}};
}

bool SetupService::accept_wifi_details(const protocol::WifiDetails& details, bool trial,
                                       LogBuffer& log, Instant now) {
  const auto versions = wifi_versions();
  if (details.version == versions.held || details.version == versions.not_joined) {
    return false;
  }
  if (!trial) {
    return hold_wifi_details(details, log, now);
  }
  if (current_wifi_trial() && details.version == wifi_trial_.get().version) {
    return false;  // A retransmission cannot extend the deadline or restart the join.
  }
  WifiTrialRecord candidate;
  candidate.base_version = versions.held;
  candidate.version = details.version;
  copy_view(details.name.bytes, candidate.name, candidate.name_size);
  copy_view(details.password.bytes, candidate.password, candidate.password_size);
  if (wifi_trial_.update_durable(candidate) != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "wifi trial write");
    return false;
  }
  wifi_trial_deadline_ = Instant::never();
  return true;
}

LinkTarget SetupService::wifi_trial_target(Instant now) {
  if (wifi_trial_deadline_.is_never() && current_wifi_trial() && wifi_trial_.get().name_size != 0) {
    wifi_trial_deadline_ = now + kWifiTrialTime;
  }
  return wifi_target();
}

LinkTarget SetupService::wifi_target() const {
  LinkTarget target = pairing().link_target();
  if (!wifi_trial_deadline_.is_never()) {
    const auto& trial = wifi_trial_.get();
    target.wifi_name = ByteView(trial.name).first(trial.name_size);
    target.wifi_password = ByteView(trial.password).first(trial.password_size);
  }
  return target;
}

bool SetupService::hold_wifi_details(const protocol::WifiDetails& details, LogBuffer& log,
                                     Instant now) {
  // SecureChannel can change the pairing key without updating this service's cache.
  PairingRecord latest{};
  MutableByteView bytes(reinterpret_cast<std::uint8_t*>(&latest), sizeof(latest));
  if (read_record(storage_, StoreKey::pairing, kPairingRecordVersion, bytes) != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "wifi pairing read");
    return false;
  }
  latest.wifi_version = details.version;
  latest.wifi_name = {};
  latest.wifi_password = {};
  copy_view(details.name.bytes, latest.wifi_name, latest.wifi_name_size);
  copy_view(details.password.bytes, latest.wifi_password, latest.wifi_password_size);
  if (pairing_.update_durable(latest) != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "wifi pairing write");
    return false;
  }
  wifi_trial_deadline_ = Instant::never();
  if (wifi_trial_.get().version != 0 && wifi_trial_.erase() != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "wifi trial erase");
    static_cast<void>(wifi_trial_.load());
  }
  return true;
}

bool SetupService::wifi_trial_joined(LogBuffer& log, Instant now) {
  if (wifi_trial_deadline_.is_never() || now > wifi_trial_deadline_) {
    return false;
  }
  const auto& trial = wifi_trial_.get();
  return hold_wifi_details({trial.version,
                            {ByteView(trial.name).first(trial.name_size)},
                            {ByteView(trial.password).first(trial.password_size)}},
                           log, now);
}

bool SetupService::wifi_trial_expired(LogBuffer& log, Instant now) {
  if (wifi_trial_deadline_ > now) {
    return false;
  }
  wifi_trial_deadline_ = Instant::never();
  WifiTrialRecord failed;
  failed.base_version = wifi_trial_.get().base_version;
  failed.version = wifi_trial_.get().version;
  if (wifi_trial_.update(failed) != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "wifi trial result write");
  }
  log.add(now, LogLevel::warning, log_code::wifi_not_joined, "wifi details not joined",
          failed.version);
  return true;
}

protocol::Identity SetupService::identity() const {
  protocol::Identity identity;
  identity.role = role();
  identity.chip_id = build_.chip_id;
  identity.firmware_version = build_.version;
  identity.paired = paired();
  if (identity.paired) {
    identity.hub_identity = pairing_.get().hub_identity;
  }
  identity.development_build = build_.development;
  return identity;
}

SetupResult SetupService::reply_identity(MutableByteView reply, SetupAction action) const {
  const auto size = protocol::encode_setup(identity(), reply);
  return SetupResult{size.ok() ? size.value() : 0, action};
}

SetupResult SetupService::reply_provision(std::uint8_t outcome, MutableByteView reply,
                                          SetupAction action) const {
  protocol::ProvisionResult result;
  result.result = outcome;
  const auto size = protocol::encode_setup(result, reply);
  return SetupResult{size.ok() ? size.value() : 0, action};
}

HalError SetupService::factory_reset() {
  const HalError error = storage_.erase_all_but_role();
  // The records' cached values must follow the erase, whatever its result.
  static_cast<void>(pairing_.erase());
  static_cast<void>(wifi_trial_.erase());
  wifi_trial_deadline_ = Instant::never();
  return error;
}

SetupResult SetupService::provision(const protocol::Provision& message, MutableByteView reply,
                                    LogBuffer& log, Instant now, LinkKind link) {
  const bool allowed = link == LinkKind::bluetooth
                           ? role() != 0 && !paired()
                           : build_.development || (role() == protocol::Role::gateway && !paired());
  if (!allowed) {
    return reply_provision(protocol::ProvisionOutcome::refused, reply, SetupAction::none);
  }
  // A new key: forget everything of the old pairing, then store the new one and a resume point
  // of one step, so a power loss before the first save cannot repeat a counter (section 4).
  const auto resume = le_bytes(static_cast<std::uint32_t>(counter_step(role())));
  if (factory_reset() != HalError::none ||
      pairing_.update(PairingRecord::from(message.pairing)) != HalError::none ||
      storage_.write(StoreKey::counter_resume, ByteView(resume)) != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "provision write");
    return reply_provision(protocol::ProvisionOutcome::refused, reply, SetupAction::restart);
  }
  return reply_provision(protocol::ProvisionOutcome::accepted, reply, SetupAction::restart);
}

SetupResult SetupService::set_role(const protocol::SetRole& message, MutableByteView reply,
                                   LogBuffer& log, Instant now) {
  if (!protocol::is_known<protocol::Role>(message.role)) {
    return reply_identity(reply, SetupAction::none);
  }
  if (role_.stored() && !build_.development) {
    return reply_identity(reply, SetupAction::none);
  }
  if (role_.stored() && role() == message.role) {
    return reply_identity(reply, SetupAction::none);
  }
  if (role_.stored() && factory_reset() != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "set role erase");
    return reply_identity(reply, SetupAction::restart);
  }
  RoleRecord record;
  record.role = message.role;
  if (role_.update(record) != HalError::none) {
    log.add(now, LogLevel::error, log_code::storage_failed, "set role write");
  }
  return reply_identity(reply, SetupAction::restart);
}

SetupResult SetupService::handle(ByteView message, MutableByteView reply, LogBuffer& log,
                                 Instant now) {
  return handle(LinkKind::usb, message, reply, log, now);
}

SetupResult SetupService::handle(LinkKind link, ByteView message, MutableByteView reply,
                                 LogBuffer& log, Instant now) {
  if (link != LinkKind::usb && link != LinkKind::bluetooth) {
    return {};
  }
  SetupResult result;
  const protocol::Error error = protocol::decode_setup(message, [&](const auto& decoded) {
    using Message = std::decay_t<decltype(decoded)>;
    if constexpr (std::is_same_v<Message, protocol::Identify>) {
      result = reply_identity(reply, SetupAction::none);
    } else if constexpr (std::is_same_v<Message, protocol::Provision>) {
      result = provision(decoded, reply, log, now, link);
    } else if constexpr (std::is_same_v<Message, protocol::Erase>) {
      if (link == LinkKind::usb && build_.development) {
        if (factory_reset() != HalError::none) {
          log.add(now, LogLevel::error, log_code::storage_failed, "erase");
        }
        result = SetupResult{0, SetupAction::restart};
      } else if (link == LinkKind::usb) {
        log.add(now, LogLevel::warning, log_code::setup_ignored, "erase in release");
      }
    } else if constexpr (std::is_same_v<Message, protocol::SetRole>) {
      if (link == LinkKind::usb) {
        result = set_role(decoded, reply, log, now);
      }
    } else {
      // Identity and provision result travel the other way.
      log.add(now, LogLevel::info, log_code::setup_ignored, "setup to hub");
    }
  });
  if (error != protocol::Error::none) {
    // A provision that does not decode is answered "not valid"; anything else is dropped.
    if (message.size() >= 2 && message[0] == protocol::kSetupMarker &&
        message[1] == protocol::setup_type::provision) {
      return reply_provision(protocol::ProvisionOutcome::not_valid, reply, SetupAction::none);
    }
    log.add(now, LogLevel::info, log_code::setup_ignored, "setup bad",
            static_cast<std::int32_t>(error));
  }
  return result;
}

}  // namespace hsn::device

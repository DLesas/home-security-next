const fs = require("node:fs");
const path = require("node:path");
const { withEntitlementsPlist, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

const targetName = "HomePushService";
const placeholder = "Open the app to see this alert.";

/** Copies the same dictionaries used by the Android service into a resource folder. */
function copyWords(projectRoot, destination) {
  const locales = path.join(projectRoot, "locales");
  for (const locale of fs.readdirSync(locales)) {
    const folder = path.join(destination, locale);
    fs.mkdirSync(folder, { recursive: true });
    for (const name of ["common.json", "push.json"])
      fs.copyFileSync(path.join(locales, locale, name), path.join(folder, name));
  }
}

/** Creates and embeds the Swift-only service target in Expo's generated Xcode project. */
function addService(project, swift, info) {
  const host = project.getFirstTarget().uuid;
  const group = project.getFirstProject().firstProject.mainGroup;
  const existing = Object.entries(project.pbxNativeTargetSection()).find(
    ([, target]) => target.name === `"${targetName}"`,
  );
  if (existing) {
    addSources(project, swift, existing[0], group);
    return;
  }
  const { uuid, pbxNativeTarget: target } = project.addTarget(
    targetName,
    "app_extension",
    targetName,
    `${info.bundleId}.${targetName}`,
  );
  for (const [type, name] of [
    ["PBXSourcesBuildPhase", "Sources"],
    ["PBXResourcesBuildPhase", "Resources"],
    ["PBXFrameworksBuildPhase", "Frameworks"],
  ])
    project.addBuildPhase([], type, name, uuid);

  const configs = project.pbxXCConfigurationList()[target.buildConfigurationList];
  for (const { value } of configs.buildConfigurations) {
    Object.assign(project.pbxXCBuildConfigurationSection()[value].buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: "YES",
      CODE_SIGN_ENTITLEMENTS: `${targetName}/Service.entitlements`,
      INFOPLIST_FILE: `${targetName}/Info.plist`,
      IPHONEOS_DEPLOYMENT_TARGET: "16.4",
      CURRENT_PROJECT_VERSION: info.buildNumber,
      MARKETING_VERSION: info.version,
      SDKROOT: "iphoneos",
      SWIFT_VERSION: "5.0",
      TARGETED_DEVICE_FAMILY: "1",
      ...(info.teamId ? { DEVELOPMENT_TEAM: info.teamId } : {}),
    });
  }

  addSources(project, swift, uuid, group);
  project.addResourceFile(
    `${targetName}/HomePushWords`,
    { target: uuid, lastKnownFileType: "folder" },
    group,
  );
  project.addResourceFile("HomePushWords", { target: host, lastKnownFileType: "folder" }, group);
  project.addResourceFile("Localizable.strings", { target: host }, group);
}

/** Registers Swift sources added since the last prebuild. */
function addSources(project, swift, target, group) {
  for (const name of swift) {
    const file = `${targetName}/${name}`;
    if (!project.hasFile(file)) project.addSourceFile(file, { target }, group);
  }
}

/** Applies push capabilities to the generated app entitlements. */
function withPushEntitlements(config) {
  const entitled = withEntitlementsPlist(config, (mod) => {
    mod.modResults["aps-environment"] = config.ios.infoPlist.HomePushAPNsEnvironment;
    mod.modResults["com.apple.developer.usernotifications.time-sensitive"] = true;
    return mod;
  });
  return withInfoPlist(entitled, (mod) => {
    mod.modResults.HomePushCriticalAlerts =
      config.ios.entitlements?.["com.apple.developer.usernotifications.critical-alerts"] === true;
    return mod;
  });
}

/** Copies the extension and its resources before adding the target to the project. */
module.exports = (config, info) =>
  withXcodeProject(withPushEntitlements(config), (mod) => {
    const { projectRoot, platformProjectRoot } = mod.modRequest;
    const service = path.join(platformProjectRoot, targetName);
    const source = path.join(projectRoot, "modules", "push", "ios");
    fs.mkdirSync(service, { recursive: true });
    const swift = ["Shared", "Extension"].flatMap((folder) => {
      const from = path.join(source, folder);
      return fs
        .readdirSync(from)
        .filter((name) => name.endsWith(".swift"))
        .map((name) => {
          fs.copyFileSync(path.join(from, name), path.join(service, name));
          return name;
        });
    });
    const infoPath = path.join(service, "Info.plist");
    const contents = fs
      .readFileSync(path.join(source, "Extension", "Info.plist"), "utf8")
      .replace("HOME_PUSH_APP_GROUP", info.appGroup);
    fs.writeFileSync(infoPath, contents);
    fs.writeFileSync(path.join(service, "Service.entitlements"), contentsForGroup(info.appGroup));
    copyWords(projectRoot, path.join(service, "HomePushWords"));
    copyWords(projectRoot, path.join(platformProjectRoot, "HomePushWords"));
    fs.writeFileSync(
      path.join(platformProjectRoot, "Localizable.strings"),
      `"push.placeholder" = "${placeholder}";\n`,
    );
    addService(mod.modResults, swift, {
      ...info,
      version: config.version,
      buildNumber: config.ios?.buildNumber ?? "1",
    });
    return mod;
  });

/** The App Group grants both container access and shared keychain access on iOS. */
function contentsForGroup(group) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array><string>${group}</string></array>
</dict>
</plist>
`;
}

/* eslint-env node */
const {
  IOSConfig,
  withAppDelegate,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require("@expo/config-plugins");
const {
  mergeContents,
} = require("@expo/config-plugins/build/utils/generateCode");
const fs = require("fs");
const path = require("path");

function accessGroup(config) {
  const bundleId = config.ios?.bundleIdentifier;
  if (!bundleId) throw new Error("Top Shelf requires expo.ios.bundleIdentifier");
  return `$(AppIdentifierPrefix)${bundleId}.topshelf.shared`;
}
const SOURCE = path.join(__dirname, "ReactTubeTopShelfHostBridge.swift");
const TAG = "reacttube-topshelf-host-bridge";

function addStartup(contents) {
  return mergeContents({
    tag: TAG,
    src: contents,
    newSrc: "    ReactTubeTopShelfHostBridge.start()",
    anchor: /^    let delegate = ReactNativeDelegate\(\)$/m,
    offset: 0,
    comment: "//",
  }).contents;
}

module.exports = config => {
  config = withEntitlementsPlist(config, mod => {
    const groups = mod.modResults["keychain-access-groups"] ?? [];
    mod.modResults["keychain-access-groups"] = [
      ...new Set([accessGroup(config), ...groups]),
    ];
    return mod;
  });

  config = withInfoPlist(config, mod => {
    mod.modResults.ReactTubeTopShelfKeychainService =
      `${config.ios.bundleIdentifier}.topshelf`;
    mod.modResults.ReactTubeTopShelfAccessGroup =
      `$(AppIdentifierPrefix)${config.ios.bundleIdentifier}.topshelf.shared`;
    const types = mod.modResults.CFBundleURLTypes ?? [];
    const exists = types.some(type =>
      (type.CFBundleURLSchemes ?? []).includes("reacttube"),
    );
    if (!exists) {
      types.push({
        CFBundleURLName: "com.reacttube.community",
        CFBundleURLSchemes: ["reacttube"],
      });
    }
    mod.modResults.CFBundleURLTypes = types;
    return mod;
  });

  config = withAppDelegate(config, mod => {
    if (mod.modResults.language !== "swift") {
      throw new Error("Top Shelf host bridge requires a Swift AppDelegate");
    }
    mod.modResults.contents = addStartup(mod.modResults.contents);
    return mod;
  });

  return withXcodeProject(config, mod => {
    const projectName = IOSConfig.XcodeUtils.getProjectName(
      mod.modRequest.projectRoot,
    );
    const appTargetUuid = IOSConfig.XcodeUtils.getApplicationNativeTarget({
      project: mod.modResults,
      projectName,
    }).uuid;
    const sources = [
      {
        source: SOURCE,
        filepath: "ReactTubeTopShelfHostBridge.swift",
      },
      {
        source: path.join(
          __dirname,
          "..",
          "..",
          "topshelf",
          "TopShelfSnapshot.swift",
        ),
        filepath: "TopShelfSnapshot.swift",
      },
      {
        source: path.join(
          __dirname,
          "..",
          "..",
          "topshelf",
          "ReactTubeTopShelfStore.swift",
        ),
        filepath: "ReactTubeTopShelfStore.swift",
      },
    ];
    for (const entry of sources) {
      fs.copyFileSync(
        entry.source,
        path.join(
          mod.modRequest.platformProjectRoot,
          projectName,
          entry.filepath,
        ),
      );
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: `${projectName}/${entry.filepath}`,
        groupName: projectName,
        project: mod.modResults,
        targetUuid: appTargetUuid,
      });
    }
    return mod;
  });
};

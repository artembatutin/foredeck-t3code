const fs = require("node:fs");
const path = require("node:path");

const { withDangerousMod } = require("expo/config-plugins");

const NO_TELEMETRY = "export EXPO_NO_TELEMETRY=1";

/**
 * A Release xcodebuild bundles the app with a fresh `expo export:embed`, which records a usage
 * event before it reads any config. Its build phase sources ios/.xcode.env first.
 */
module.exports = function withXcodeEnvNoTelemetry(config) {
  return withDangerousMod(config, [
    "ios",
    (nextConfig) => {
      const xcodeEnvPath = path.join(nextConfig.modRequest.platformProjectRoot, ".xcode.env");
      const current = fs.existsSync(xcodeEnvPath) ? fs.readFileSync(xcodeEnvPath, "utf8") : "";
      if (current.split("\n").includes(NO_TELEMETRY)) return nextConfig;
      const body = current.length === 0 || current.endsWith("\n") ? current : `${current}\n`;
      fs.writeFileSync(xcodeEnvPath, `${body}${NO_TELEMETRY}\n`, "utf8");
      return nextConfig;
    },
  ]);
};

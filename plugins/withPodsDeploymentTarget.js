const { withPodfile } = require("expo/config-plugins");

// Xcode 27 refuses any target whose IPHONEOS_DEPLOYMENT_TARGET is below 15.0.
// React Native's post_install raises the old targets some pods declare, but
// only on each pod's main target: the resource bundle targets CocoaPods adds
// (SDWebImage-SDWebImage, RNCAsyncStorage_resources, RNSVGFilters...) keep the
// podspec's 9.0 / 12.4 / 13.4 and fail the build. This raises every target in
// the Pods project to the app's own deployment target, never lowers one.
const MARKER = "# komfy: pods deployment target floor";

const SNIPPET = `    ${MARKER}
    pods_min_ios = (podfile_properties['ios.deploymentTarget'] || '15.1').to_f
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_config|
        current = build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        if current.nil? || current.to_f < pods_min_ios
          build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = pods_min_ios.to_s
        end
      end
    end
`;

module.exports = function withPodsDeploymentTarget(config) {
  return withPodfile(config, (config) => {
    const contents = config.modResults.contents;
    if (contents.includes(MARKER)) return config;
    const anchor = /^(\s*post_install do \|installer\|\n)/m;
    if (!anchor.test(contents)) {
      throw new Error("withPodsDeploymentTarget: no post_install block found in the Podfile");
    }
    config.modResults.contents = contents.replace(anchor, `$1${SNIPPET}`);
    return config;
  });
};

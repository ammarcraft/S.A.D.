const { withStringsXml } = require("expo/config-plugins");

module.exports = function withSadDisplayName(config) {
  return withStringsXml(config, (cfg) => {
    const strings = cfg.modResults.resources.string || [];
    const appName = strings.find((item) => item.$ && item.$.name === "app_name");
    if (appName) {
      appName._ = "S.A.D.";
    } else {
      strings.push({ $: { name: "app_name" }, _: "S.A.D." });
    }
    cfg.modResults.resources.string = strings;
    return cfg;
  });
};

const fs = require("fs");
const NodePolyfillPlugin = require("node-polyfill-webpack-plugin");

class CopySkiaWasmPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap("CopySkiaWasmPlugin", (compilation) => {
      compilation.hooks.processAssets.tapPromise(
        {
          name: "CopySkiaWasmPlugin",
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL
        },
        async () => {
          const sourcePath = require.resolve("canvaskit-wasm/bin/full/canvaskit.wasm", {
            paths: [require.resolve("@shopify/react-native-skia")]
          });
          const assetName = "canvaskit.wasm";

          if (compilation.getAsset(assetName)) {
            return;
          }

          compilation.emitAsset(
            assetName,
            new compiler.webpack.sources.RawSource(await fs.promises.readFile(sourcePath))
          );
        }
      );
    });
  }
}

function applySkiaWebConfig(config) {
  config.resolve = config.resolve || {};
  config.resolve.alias = {
    ...(config.resolve.alias || {}),
    "react-native-reanimated/package.json": require.resolve(
      "react-native-reanimated/package.json"
    ),
    "react-native-reanimated": require.resolve("react-native-reanimated"),
    "react-native/Libraries/Image/AssetRegistry": false
  };
  config.resolve.fallback = {
    ...(config.resolve.fallback || {}),
    fs: require.resolve("react-native-level-fs"),
    path: require.resolve("path-browserify")
  };
  config.plugins = [
    ...(config.plugins || []),
    new CopySkiaWasmPlugin(),
    new NodePolyfillPlugin()
  ];

  return config;
}

module.exports = async function configureWebpack(env = {}, argv = {}) {
  try {
    const expoWebpackConfig = require("@expo/webpack-config");
    const createExpoWebpackConfigAsync =
      expoWebpackConfig.default || expoWebpackConfig;
    const config = await createExpoWebpackConfigAsync(env, argv);
    return applySkiaWebConfig(config);
  } catch {
    return applySkiaWebConfig({
      mode: argv.mode || "development",
      context: __dirname,
      resolve: {
        extensions: [
          ".web.tsx",
          ".web.ts",
          ".tsx",
          ".ts",
          ".web.jsx",
          ".web.js",
          ".jsx",
          ".js"
        ]
      },
      module: {
        rules: []
      },
      plugins: []
    });
  }
};

module.exports.applySkiaWebConfig = applySkiaWebConfig;

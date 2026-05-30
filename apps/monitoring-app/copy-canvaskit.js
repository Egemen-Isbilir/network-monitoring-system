// This script is used to copy canvaskit.wasm from node_modules to web runtime folders.

const fs = require("fs");
const path = require("path");

const wasmSrc = require.resolve("canvaskit-wasm/bin/full/canvaskit.wasm", {
  paths: [require.resolve("@shopify/react-native-skia")],
});

function copyWasm(destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(wasmSrc, destination);
}

copyWasm(path.join(process.cwd(), "public", "canvaskit.wasm"));
copyWasm(
  path.join(
    path.dirname(require.resolve("@expo/router-server/node/render")),
    "canvaskit.wasm"
  )
);

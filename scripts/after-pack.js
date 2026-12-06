'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { verifyNativePackagePayload } = require('../bin/native-package-gate.cjs');
const { verifyRuntimeRoot, verifyWindowsVcAppLocalFiles, verifyWindowsVcImportClosure } = require('../bin/runtime-gate.cjs');
const { selectPackagedResources, targetArchitectures } = require('./lib/pack-target.cjs');
const { verifyPackagedEntrypointPayload } = require('../bin/packaged-entrypoint-gate.cjs');
const {
  verifySherpaOnnxRoot,
  verifyEmbeddingModelRoot,
  verifyMacHardenedRuntimeEntitlements,
} = require('../bin/packaged-resource-gate.cjs');

exports.default = async function({ appOutDir, electronPlatformName: platform, arch: targetArch, packager }) {
  const resourcesPath = platform === 'darwin'
    ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(appOutDir, 'resources');

  const arches = targetArchitectures(targetArch), allowedKeys = arches.map(arch => platform + '-' + arch);
  selectPackagedResources(resourcesPath, platform, arches);
  verifyPackagedEntrypointPayload(path.join(resourcesPath, 'app.asar.unpacked'));
  verifyEmbeddingModelRoot(path.join(resourcesPath, 'embedding-model'));
  verifySherpaOnnxRoot(path.join(resourcesPath, 'sherpa-onnx'));
  for (const arch of arches) {
    verifyRuntimeRoot(path.join(resourcesPath, 'runtime'), platform, arch, { allowedKeys });
    verifyNativePackagePayload(path.join(resourcesPath, 'app.asar.unpacked', 'node_modules'), platform, arch);
    if (platform === 'win32') {
      verifyWindowsVcAppLocalFiles(appOutDir, arch);
      verifyWindowsVcImportClosure(appOutDir, arch);
    }
  }

  if (platform === 'darwin') {
    const projectRoot = path.resolve(__dirname, '..');
    const packageJson = require(path.join(projectRoot, 'package.json'));
    verifyMacHardenedRuntimeEntitlements(packageJson.build, projectRoot);

    // Provisioning keeps verified Python source archives in its shared cache.
    // Only the extracted interpreter is shipped and signed on macOS.
    for (const key of allowedKeys)
      fs.rmSync(path.join(resourcesPath, 'runtime', 'python', key, 'archive'), { recursive: true, force: true });
  }
};

const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Allow .bin weight files from TF.js bundled models to be resolved by Metro
config.resolver.assetExts.push('bin');
// Allow .tflite model files to be bundled as assets
config.resolver.assetExts.push('tflite');

// TF.js packages use the package.json "exports" field to ship different builds
// for browser/Node/worker. Metro's experimental exports resolver picks the wrong
// variant on Android/iOS (Hermes), causing internal util objects to be undefined
// (symptoms: "cannot read property 'isTypedArray' of undefined").
// Disabling package exports forces Metro to fall back to the "main" field, which
// resolves to the correct CommonJS build.
config.resolver.unstable_enablePackageExports = false;

// @tensorflow/tfjs-react-native imports @react-native-async-storage/async-storage
// only for its asyncStorageIO model serialiser, which we never use.
// Point the import at a no-op stub so we don't have to install the package.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === '@react-native-async-storage/async-storage') {
    return { filePath: require.resolve('./mocks/async-storage.js'), type: 'sourceFile' };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
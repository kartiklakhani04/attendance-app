// Stub for @react-native-async-storage/async-storage.
// @tensorflow/tfjs-react-native imports this only for its asyncStorageIO model
// serialiser, which we never call. All methods are intentional no-ops.
const AsyncStorage = {
  getItem: async () => null,
  setItem: async () => null,
  removeItem: async () => null,
  mergeItem: async () => null,
  clear: async () => null,
  getAllKeys: async () => [],
  multiGet: async () => [],
  multiSet: async () => null,
  multiRemove: async () => null,
};

module.exports = AsyncStorage;
module.exports.default = AsyncStorage;

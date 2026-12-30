module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/__tests__/**/*.test.{ts,tsx}'],
  // Whole matches run in some tests, and CI machines are slow.
  testTimeout: 30_000,
  // Before the preset's own pattern for pictures.
  transform: { '^.+\\.webp$': '<rootDir>/__tests__/helpers/pictureTransformer.js' },
  // Babel helpers of the files in ../shared and ../client/src are resolved from here, as in Metro.
  modulePaths: ['<rootDir>/node_modules'],
  // The preset's pattern plus react-native-skia, whose sources src/draw/skiaPackage.ts uses.
  transformIgnorePatterns: ['node_modules/(?!((jest-)?react-native|react-native-skia|@react-native(-community)?)/)'],
};

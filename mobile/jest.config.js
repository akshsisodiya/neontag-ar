module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/__tests__/**/*.test.{ts,tsx}'],
  // Babel helpers of the files in ../shared and ../client/src are resolved from here, as in Metro.
  modulePaths: ['<rootDir>/node_modules'],
};

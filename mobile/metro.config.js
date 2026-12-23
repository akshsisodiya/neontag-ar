const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const root = path.resolve(__dirname, '..');
const packages = path.join(__dirname, 'node_modules');
const escape = (p) => p.replace(/[/\\^$*+?.()|[\]{}]/g, '\\$&');

/**
 * The game logic is imported from the web app (../shared, ../client/src). Packages come only from mobile/node_modules:
 * the root's node_modules belong to the web app and hold other versions.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  watchFolders: [path.join(root, 'shared'), path.join(root, 'client', 'src')],
  resolver: {
    nodeModulesPaths: [packages],
    blockList: [
      new RegExp(`^${escape(path.join(root, 'node_modules'))}[/\\\\].*`),
      /[/\\](android|ios)[/\\](app[/\\])?(build|Pods|\.cxx)[/\\].*/,
    ],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);

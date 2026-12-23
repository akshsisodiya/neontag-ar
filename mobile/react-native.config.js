// In-repo native code is autolinked like a library, so nothing has to be added to the Gradle or Xcode project by hand.
const path = require('path');

module.exports = {
  dependencies: {
    'neontag-native': { root: path.join(__dirname, 'modules/neontag-native') },
  },
};

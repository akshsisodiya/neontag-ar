// require('x.webp') gives the file's place, so that Image.resolveAssetSource() finds an address as it does in the app.
module.exports = { process: (_, file) => ({ code: `module.exports = { uri: ${JSON.stringify(file)} };` }) };

// macOS asks before an app reaches other devices on the home network (her
// Jellyfin server, for one), but only if the app says why in its Info.plist.
// Electron's own bundle does not, so this adds the reason and signs the
// bundle again (ad hoc, as it was). Safe to run on every start.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

if (process.platform !== 'darwin') process.exit(0)

const bundle = path.join(path.dirname(require('electron')), '..', '..')
const plist = path.join(bundle, 'Contents', 'Info.plist')
const KEY = 'NSLocalNetworkUsageDescription'
const WHY = 'Cosmos reaches servers on your home network that you connect it to, such as your Jellyfin library for her TV.'

const buddy = (cmd) => execFileSync('/usr/libexec/PlistBuddy', ['-c', cmd, plist], { stdio: 'pipe' }).toString().trim()

let have = ''
try {
  have = buddy(`Print :${KEY}`)
} catch {
  // Not there yet.
}
if (have !== WHY) {
  if (have) buddy(`Set :${KEY} ${WHY}`)
  else buddy(`Add :${KEY} string ${WHY}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' })
  console.log('Cosmos may now ask macOS for local network access.')
}

// Deny Node filesystem mutations outside the synthetic tree (including through links).
const fs = require('node:fs')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { syncBuiltinESMExports } = require('node:module')
module.exports = temporary => {
const blocked = []
const restorers = []
function replace(object, key, value) {
  const previous = object[key]
  object[key] = value(previous)
  restorers.push(() => { object[key] = previous })
}
function writable(value) {
  const target = value instanceof URL ? fileURLToPath(value) : String(value)
  let ancestor = path.resolve(target)
  const tail = []
  while (!fs.existsSync(ancestor)) {
    tail.unshift(path.basename(ancestor))
    const parent = path.dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  const canonical = path.join(fs.realpathSync(ancestor), ...tail)
  if (canonical === temporary || canonical.startsWith(temporary + path.sep)) return
  blocked.push({ operation: 'write', path: target })
  throw new Error(`Read-only profile boot blocked mutation outside fixture: ${target}`)
}
for (const name of ['appendFile', 'chmod', 'chown', 'copyFile', 'cp', 'link', 'mkdir',
  'mkdtemp', 'rename', 'rm', 'rmdir', 'symlink', 'truncate', 'unlink', 'utimes', 'writeFile']) {
  // Source is read-only for copy, link and symlink; rename mutates both paths.
  const indexes = ['copyFile', 'cp', 'link', 'symlink'].includes(name) ? [1]
    : name === 'rename' ? [0, 1] : [0]
  for (const [object, key] of [[fs, name], [fs, name + 'Sync'], [fs.promises, name]]) {
    if (typeof object[key] !== 'function') continue
    replace(object, key, original => function (...args) {
      indexes.forEach(index => writable(args[index]))
      return original.apply(this, args)
    })
  }
}
for (const [object, key] of [[fs, 'open'], [fs, 'openSync'], [fs.promises, 'open']]) {
  replace(object, key, original => function (file, flags, ...args) {
    const writes = typeof flags === 'number'
      ? flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT
        | fs.constants.O_TRUNC | fs.constants.O_APPEND)
      : /[wa+]/.test(flags)
    if (writes) writable(file)
    return original.call(this, file, flags, ...args)
  })
}

replace(fs, 'createWriteStream', original => function (file, ...args) { writable(file); return original.call(this, file, ...args) })
syncBuiltinESMExports()
return { blocked, restore() { restorers.reverse().forEach(restore => restore()); syncBuiltinESMExports() } }
}

// @ts-check
/**
 * The app's own finder, for scripts that run without Vite: Node takes the types
 * away by itself, and only has to be told that `./words` means `./words.ts`.
 * Import this first, and the modules of `src` after it with `import()`.
 */
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (specifier, context, next) => {
    const isOurs = /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.includes('/src/')
    return next(isOurs ? `${specifier}.ts` : specifier, context)
  },
})

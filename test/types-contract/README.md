# Type declaration contract

Checks what TypeScript consumers get from the published declarations: format inference,
`variants()` results, option types and `OptimizerError` narrowing. Runtime limits that the
declarations do not express, such as numeric ranges, are out of scope.

```sh
npm run build
npx tsc --noEmit -p test/types-contract/tsconfig.json   # emitted dist/ declarations
node --test test/types-contract/packed.test.cjs         # packed and installed tarball
```

`packed.test.cjs` also removes every `@ts-expect-error` in a temporary copy and requires the
compiler to report exactly the error code each one names. To add a negative assertion, write
`// @ts-expect-error TSxxxx: reason` directly above a single-line statement.

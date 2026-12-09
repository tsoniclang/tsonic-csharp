# `@tsonic/target-csharp`

C# target pack for Tsonic. This package owns C# target analysis, exact .NET
provider relations, Roslyn-shaped planning and printing, generated `.csproj`
artifacts, and .NET toolchain handoff.

Canonical product documentation lives in the Tsonic repository:

- [C# manual](https://github.com/tsoniclang/tsonic/tree/main/docs/manual/targets/csharp)
- [C# reference](https://github.com/tsoniclang/tsonic/tree/main/docs/reference/targets/csharp)
- [Target-pack architecture](https://github.com/tsoniclang/tsonic/blob/main/docs/architecture/target-pack-contract.md)

## Use in a project

Install Node.js 22.18 or newer and a .NET SDK for your selected framework, then create, install, and
run a complete project:

```sh
npm create tsonic@latest hello-csharp -- --target csharp
cd hello-csharp
npm start
```

The [first C# project guide](https://github.com/tsoniclang/tsonic/blob/main/docs/manual/get-started.md#build-a-c-application)
contains a complete source file, project configuration, native build, and run.

## Package entry points

| Export | Purpose |
| --- | --- |
| `@tsonic/target-csharp` | Target plugin |
| `@tsonic/target-csharp/source` | C# native declaration files, declaration provider, language semantics, and safety marker identities |
| `@tsonic/target-csharp/provider` | Generic C# provider-authoring contract |
| `@tsonic/target-csharp/provider/dotnet` | .NET provider-authoring helpers |

Provider authors calling `createDotnetReflectionTypeDataProvider` directly
must supply absolute, caller-owned `storage.toolBuildRoot` and
`storage.cacheRoot` paths. Normal Tsonic projects receive project-owned cache
paths from the compiler and do not configure these values.

In the selected C# session, `providerReferences.assemblies` and
`providerReferences.directories` supply reflection metadata for checking
source. They do not add links to generated projects. To both check against
and link a DLL in a generated project, use `references.assemblies` with its
`include` and `hintPath`. Relative paths resolve from the project directory,
not the generated output directory. In user-owned mode the pack emits source
without editing the native project.

## Develop this target pack

The sibling Tsonic packages and runtime repositories must be available through
the workspace dependencies.

```sh
npm install
npm run build
npm test
```

`npm run build` uses the package's pinned native TypeScript compiler and installed declarations.
`npm test` builds the package and .NET fixtures before running the full C# test bank serially under the Host resource guard.

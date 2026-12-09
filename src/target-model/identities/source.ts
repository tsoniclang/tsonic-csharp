export const csharpTypesModule = "@tsonic/csharp/types.js";
export const csharpLangModule = "@tsonic/csharp/lang.js";

export const csharpTargetId = "csharp";
export const csharpTargetProviderId = "csharp-provider";
export const csharpProviderVersion = "0.0.1";
export const csharpSourceSemanticsExtensionId = "tsonic.csharp.source-semantics";
export const csharpSourceVirtualModulesProviderId = "tsonic.csharp.source-virtual-modules";
export const csharpNativePointerExport = "ptr";
export const csharpSafetyProviderNames = Object.freeze({
  moduleSpecifier: csharpLangModule,
  unsafeContextExport: "unsafe",
  safetyExport: "safety",
  safetyBuilderExport: "__TsonicCsharpSafetyBuilder",
  safetyMemberBuilderExport: "__TsonicCsharpSafetyMemberBuilder",
});

export const csharpSourceSafetyProvider = Object.freeze({
  providerId: csharpSourceVirtualModulesProviderId,
  providerVersion: csharpProviderVersion,
  providerModuleId: csharpLangModule,
  names: csharpSafetyProviderNames,
});
export const csharpSourceSafetyProviders = Object.freeze([csharpSourceSafetyProvider]);

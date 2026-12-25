// Server/session protocol surface.
//
// This barrel is deliberately separate from the package root: importing it never becomes a
// browser-root dependency. Browser code uses type-only imports from `shared/` or `types/` instead.
export * from './protocol';
export * from './turn-projector';

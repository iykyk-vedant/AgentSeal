# AgentSeal dashboard page override

This page override applies to the M02 dashboard, sign-in, and workspace setup screens. The generated Master file classifies this product as a password manager and recommends a dark palette; those recommendations do not fit the product. Keep `docs/UI.md` authoritative.

## Applied direction

- Light-first security SaaS interface; no marketing hero, fabricated data, gradients, or glass effects.
- Canvas `#F7F8FA`, surface `#FFFFFF`, muted surface `#F1F4F6`, ink `#17212E`, muted text `#475569`, subdued text `#5D6978`, primary `#126B64`, focus `#237DAD`, and standard border `#E2E7EC`.
- 4px spacing grid; 232px desktop sidebar, 208px at 1024–1279px, 64px compact rail at 768–1023px, and a closed drawer below 768px. Header is 64px desktop and 56px compact/mobile.
- Inter only when a licensed local asset is available; current build uses the specified system font fallback. No runtime font downloads.
- Use Lucide outline icons only. Provide visible focus, semantic landmarks, keyboard support, reduced motion, and WCAG AA contrast.
- Show authenticated API data only. Task, audit, and credit metrics are explicitly unavailable until their services exist; API failures show persistent retry controls.
- Sign-in uses the API through same-origin route handlers. Session and selected-tenant cookies are HttpOnly and SameSite=Lax. Organization membership is checked by the API before tenant selection is saved.

## Reference

Product tokens, layout, route, component, copy, and accessibility specifications are in `docs/UI.md`; product behavior and security rules remain in `docs/PRD.md`.

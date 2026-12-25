# Inactive inherited source

These files came with the copied assistant application. Since DM-01 they are
**not routed, not built and not reachable** from Datamatic. Next.js serves only
what is under `app/`, and nothing under `app/` imports this folder.

| Path | Was | Why it is inactive |
|---|---|---|
| `routes/(dashboard)/**` | The assistant's signed-in area: chat, workspaces, knowledge, library, repositories, search, skills, plugins, settings and personal API keys | Assistant-only features. Datamatic's signed-in landing is `/today`. |
| `routes/(auth)/register/page.tsx` | Self-registration | Datamatic accounts are issued by the company, not self-registered. |

The components, hooks and stores these pages used stay where they were
(`components/`, `lib/`) because document, evidence and design primitives
among them may be reused. Type checking and linting still cover this folder,
so it cannot silently rot.

To restore a route for review, move it back under `app/` in a disposable
mirror, never in the working copy.

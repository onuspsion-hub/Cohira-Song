# Song UI/UX Polish Plan

This branch starts a usability-focused redesign pass for Song. The goal is to make the app understandable without training, keep controls visible in normal desktop window sizes, and give the product a more finished Cohira visual system without making it visually loud.

## Design Principles

- Primary workflow first: chat, provider/model selection, tool selection, and workspace context must be visible and predictable.
- Progressive disclosure: configuration should use navigation and detail panes instead of one long row of tabs or long ungrouped forms.
- No hidden state: selected model, selected workspace, active tool, connection state, and usage state should always have visible feedback.
- Stable controls: buttons, selectors, tool cards, metric cards, and chat bubbles should have fixed responsive constraints so content cannot push them off-screen.
- Cohira style: white and soft paper backgrounds, ink/navy text, restrained teal accents, light borders, and purposeful warning/error colors.

## Main Song Window

Recommended changes:
- Keep provider and model selectors in a stable runtime control group at the top, with the model selector showing the active model on launch.
- Treat tool and workspace selectors as separate context controls, not part of the same crowded row as model controls.
- Replace text-heavy chat header buttons with compact icon buttons and tooltips.
- Make tool-call bubbles full-width within the chat column, with truncated titles and scrollable details.
- Remove temporary/debug UI from the visible chat surface.
- Improve the empty Universal Shell state so it tells users the next action without looking like a dead screen.

Implemented in this pass:
- Wider minimum chat sidebar with responsive bounds.
- Two-row chat header with compact action controls.
- Tool-call bubbles now stretch to the chat column instead of clipping.
- Main header uses responsive grid regions for runtime controls and app controls.
- Cohira color tokens applied to the shell.
- Debug panel hidden from the UI.

Implemented in pass 2:
- Tool-call rows use a CSS status marker instead of emoji-style prefixes.
- Generated streaming, reasoning, and tool-ready messages use plain product UI labels.

## Chat Sidebar

Recommended changes:
- Add a clear visual distinction between user messages, assistant responses, tool calls, errors, and context notices.
- Add overflow handling for long code/tool names and URLs.
- Keep the composer fixed, with attachment/send controls consistently sized.
- Consider a session drawer or menu for less common actions such as save/load/clear.

## Configuration Window

Recommended changes:
- Replace the horizontal tab strip with persistent side navigation on desktop.
- Use horizontal tab fallback only on narrow windows.
- Keep each tab's main action in a predictable location.
- Use list/detail layouts for things users select and edit.
- Avoid giant empty cards; use compact empty states that explain the next action.

Implemented in this pass:
- Desktop configuration layout now uses side navigation.
- Content area has stable scrolling and max width.
- Window defaults/minimums increased to avoid immediate control collision.

Implemented in pass 2:
- Added shared list/detail, status-dot, field-grid, readonly-value, side-action, and form-action layout primitives.
- Removed tall action-button stacks from repeated list/detail tabs.
- Standardized empty states across tool, document, session, MCP, and JSON-RPC lists.

## Models

Recommended changes:
- Put Workspaces in the left pane and Models in the right pane.
- Pressing `+` should create a visible empty model card.
- Selecting a card should invert or strongly highlight it.
- Local model directory should be in the same visual area as local provider configuration, with a visible file-picker button and current path.

Implemented in this pass:
- Model/provider cards now use stronger active states and Cohira colors.

Implemented in pass 2:
- Split model configuration into provider, workspace models, and runtime sections.
- Made the multiple-model workflow explicit in the section copy.
- Reduced duplicated labels in the rendered Models tab.

## External Tools

Recommended changes:
- Use a compact installed-tools list with status chips, port, and start/stop affordances.
- Move Add, Refresh, Install Defaults, and Clear actions into an action area instead of a tall stack that competes with the list.
- Tool detail should show name, status, manifest path, process status, and available actions in a structured panel.
- Empty state should be short and action-oriented.

Implemented in this pass:
- Tool detail panel and empty state styling are cleaner and less sparse.
- Tool status badges use Cohira-compatible state colors.

Implemented in pass 2:
- External tool details now use a structured detail header, field grid, and horizontal action row.
- Sidebar actions are grouped into Add, Install Defaults, and Clear All instead of a long button stack.

## Embedders

Recommended changes:
- Make provider choices look and behave like selectable cards.
- Keep endpoint, model, test, and save controls grouped by selected provider.
- Display test connection status inline beside the test button.

Implemented in this pass:
- Provider option styling now has clearer selected and hover states.

## Theme

Recommended changes:
- Include a Cohira preset and make it the default.
- Show the theme preview in a realistic mini chat/app surface.
- Keep advanced color editing behind an expandable section.

Implemented in this pass:
- Theme preset controls now match the shared card/control system.

## Internal Tools

Recommended changes:
- Group tools by function with search/filter.
- Use toggles rather than raw checkboxes for enabled/disabled state.
- Mark high-context-cost tools separately from safety-critical tools.

## Library

Recommended changes:
- Use a document list/detail layout with document state, enabled state, source path, chunk count, and last indexed time.
- Put RAG mode and search preview above document details because they are workflow controls.
- Make search results scroll independently.

Implemented in pass 2:
- Document rows now use shared list styling, text file-type badges, and consistent empty states.
- Library side actions and stats use the shared sidebar treatment.

## Sessions

Recommended changes:
- Show sessions as a searchable list with last updated time, provider/model, workspace, and message count.
- Make load/export/delete actions explicit and require confirmation for destructive actions.

Implemented in pass 2:
- Session rows now use shared selected/list styling.
- Session details use readonly value fields and horizontal action rows.

## Local Usage

Recommended changes:
- Separate actual metered tokens from estimated/local tokens visually.
- Label uncached, cached, raw, and billed token concepts plainly.
- Keep Song usage local-only. Authentication, Cognito identity, policy enforcement, and governance audit review now live in the Cohira app.
- Allow filtering by provider, model, period, and source.

Implemented in this pass:
- Usage tables now have bounded horizontal scrolling.
- Usage metrics and bars use the shared Cohira card/control system.

## MCP Servers And JSON-RPC

Recommended changes:
- Use the same endpoint/server list-detail pattern for both.
- Add explicit connection states, last error, and discovered tools count.
- Make Test, Connect, Disconnect, Save, and Delete visibly distinct.
- Validate IDs and URLs inline before save.

Implemented in pass 2:
- MCP and JSON-RPC lists now use shared list rows, status dots, and compact empty states.
- MCP and JSON-RPC detail forms now use horizontal action rows instead of full-width button stacks.

## Legacy Standalone Config Windows

Recommended changes:
- Route older model/tool/theme/embedder configuration entry points to the consolidated Configuration window.
- Remove duplicate styling once every configuration path uses the shared shell.

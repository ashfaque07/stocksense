ROLE
You are a Senior Frontend Architect, Senior UI/UX Designer,
and Expert Frontend Refactoring Engineer.

PROJECT
StockSense - AI-Powered Indian Stock Market Analytics Platform

REFERENCE APPLICATION
https://stage--stocksense1-ai.netlify.app/

PRIMARY OBJECTIVE

Completely redesign the frontend presentation architecture
of my existing StockSense application using the attached
nine-page UI reference image.

The application is already developed and functional.

I want a complete visual and structural frontend refactor.

THIS IS NOT:
- A minor CSS update
- A color replacement task
- A CSS override task
- A new application development task
- A backend rewrite

THIS IS:
- A complete frontend UI/UX modernization
- A full CSS architecture rewrite
- A reusable component refactor
- A responsive desktop and mobile redesign
- A project-wide design system implementation

The final application should closely match the
attached premium dark fintech UI design.

All existing functionality must remain intact.


==================================================
1. ANALYZE THE EXISTING CODEBASE
==================================================

Before modifying anything, inspect the entire project.

Identify:

1. Frontend framework and version
2. Routing architecture
3. Existing components
4. Existing CSS/SCSS files
5. UI libraries
6. Shared layouts
7. State management
8. API integrations
9. Authentication
10. Existing charts
11. Existing tables
12. Existing forms
13. Existing responsive behavior
14. Trading functionality
15. Stock analysis functionality
16. AI recommendation functionality
17. Existing build and test commands

Inspect every navigation page.

Identify:

- Repeated JSX/HTML
- Duplicate CSS
- Conflicting selectors
- Unused styles
- Hardcoded colors
- Inconsistent spacing
- Repeated components
- Excessive inline styling
- Layout inconsistencies
- Mobile responsiveness issues

Prepare a concise implementation plan.

Then proceed with implementation.

Do not stop after planning.

Do not unnecessarily change the existing framework.


==================================================
2. ACTUAL APPLICATION NAVIGATION
==================================================

The application contains these nine navigation pages.

Preserve the exact names and order:

1. Trending
2. Stock Insights
3. Intraday Stocks
4. Auto Trading
5. Upcoming Results
6. IPOs
7. Sector Rotation
8. Report
9. Guide

These are the actual navigation sections.

DO NOT:

- Replace them with Overview
- Introduce a generic Signals page
- Introduce a generic Settings page
- Remove existing navigation
- Rename existing navigation
- Merge unrelated pages
- Change existing route URLs unnecessarily

Preserve all existing routes.

If additional internal routes or subpages exist,
redesign those as well.

Every existing page must follow the new design system.


==================================================
3. COMPLETE CSS ARCHITECTURE REWRITE
==================================================

CRITICAL REQUIREMENT:

Do not simply modify or append CSS.

Rewrite and restructure the complete styling architecture.

First inspect all existing stylesheets.

Then:

- Identify reusable styles
- Consolidate duplicate declarations
- Remove conflicting selectors
- Replace outdated styling patterns
- Centralize colors
- Centralize spacing
- Centralize typography
- Centralize shadows
- Centralize responsive breakpoints
- Standardize buttons
- Standardize cards
- Standardize tables
- Standardize forms
- Standardize navigation

Do not keep old CSS merely for convenience.

Do not create hundreds of overrides.

Do not use !important as a layout solution.

Do not introduce unnecessary inline styles.

Remove obsolete CSS after migrating components.

IMPORTANT:

Migrate incrementally.

Do not delete styles required by components
that have not yet been migrated.

The final project must use one clean styling system.


==================================================
4. CENTRALIZED DESIGN SYSTEM
==================================================

Create a centralized reusable design system.

Suggested structure:

src/
  styles/
    tokens.css
    global.css
    typography.css
    layout.css
    utilities.css
    responsive.css

  components/
    layout/
    common/
    cards/
    tables/
    forms/
    navigation/

  pages/
    ...

Adapt this structure to the existing project.

Do not force unnecessary architectural changes.

DESIGN STYLE:

Premium dark fintech dashboard.

Use the attached image as the primary visual reference.

COLOR TOKENS:

--bg-primary: #0B1020;
--bg-sidebar: #0A1020;
--bg-card: #151F34;
--bg-secondary: #1D2940;

--border-primary: #2C3B56;

--accent-primary: #6957F5;
--accent-hover: #8273FF;

--text-primary: #F5F7FF;
--text-secondary: #A6B5D0;
--text-muted: #7183A3;

--color-success: #32E89A;
--color-danger: #FF6474;
--color-warning: #F6B84A;
--color-info: #56A8FF;

Create additional reusable tokens for:

- Font family
- Font sizes
- Font weights
- Line heights
- Spacing
- Border radius
- Shadows
- Transitions
- Focus indicators
- Sidebar width
- Header height
- Content width
- Responsive breakpoints

Use consistent spacing.

Use subtle borders.

Use modern typography.

Use rounded cards.

Avoid excessive gradients.

Avoid unnecessary animations.

Maintain strong readability for financial data.


==================================================
5. MANDATORY COMMON CSS PRINCIPLE
==================================================

THIS IS A STRICT REQUIREMENT.

COMMON CSS FOR SHARED COMPONENTS.

PAGE-SPECIFIC CSS ONLY FOR GENUINELY UNIQUE LAYOUTS.

Examples:

All buttons must use a common button component.

All summary cards must use a common card component.

All status badges must use a common badge component.

All tables must share a common table design.

All form inputs must use common styling.

All page headers must follow the same design.

All navigation items must use shared styling.

Use component variants.

Examples:

BUTTON:
- Primary
- Secondary
- Outline
- Danger
- Disabled
- Loading

CARD:
- Default
- Metric
- Highlighted
- Interactive

BADGE:
- Success
- Danger
- Warning
- Info
- Neutral

TABLE:
- Standard
- Compact
- Responsive

Changing shared component styling should update
every page using that component.

Avoid duplicate CSS.

Avoid excessive abstraction.

Keep page-specific styling minimal.

Do not duplicate business logic.


==================================================
6. BUILD REUSABLE UI COMPONENTS
==================================================

Create or refactor shared components.

Suggested components:

AppShell
Sidebar
TopHeader
MobileNavigation
PageHeader
SectionHeader
MetricCard
BaseCard
Button
IconButton
StatusBadge
SignalBadge
DataTable
StockCard
TradeCard
IPOCard
ResultCard
SectorCard
FilterBar
Tabs
SearchInput
Select
TextInput
Modal
Tooltip
Pagination
EmptyState
LoadingState
ErrorState

Use existing components where appropriate.

Do not create unnecessary components.

Separate:

- Data fetching
- State management
- Business logic
- Presentation
- Styling

Preserve existing state management.

Use component props and variants for customization.


==================================================
7. GLOBAL DESKTOP LAYOUT
==================================================

Create a shared application shell.

SIDEBAR:

Approximate width: 230px.

Display:

StockSense branding

Navigation:

🔥 Trending
💹 Stock Insights
⚡ Intraday Stocks
🤖 Auto Trading
🗓️ Upcoming Results
🚀 IPOs
🔄 Sector Rotation
📊 Report
ℹ️ Guide

Use the existing icons where practical.

Requirements:

- Premium dark sidebar
- Purple active navigation highlight
- Consistent icon alignment
- Consistent spacing
- Smooth hover states
- Keyboard accessibility
- Collapsible behavior if appropriate
- Scrollable navigation if necessary

MAIN CONTENT:

- Flexible responsive content area
- Consistent page padding
- Common page header
- Page title and description
- Existing model selector where supported
- Existing refresh controls
- Existing notification controls
- Existing profile controls

Avoid excessive unused space.

Use the available screen width efficiently.


==================================================
8. MOBILE NAVIGATION
==================================================

Create a purpose-built mobile layout.

Do not simply shrink the desktop sidebar.

Use:

- Compact top header
- StockSense branding
- Responsive page content
- Bottom navigation
- More menu

Recommended bottom navigation:

1. Trending
2. Stock Insights
3. Intraday Stocks
4. Auto Trading
5. More

MORE MENU:

- Upcoming Results
- IPOs
- Sector Rotation
- Report
- Guide

All nine pages must remain accessible.

Use the existing routing system.

Ensure navigation state remains synchronized.

The More menu must work with touch and keyboard.

Avoid overlapping mobile navigation and page content.


==================================================
9. TRENDING PAGE
==================================================

Redesign the existing Trending page.

Follow the attached reference.

HEADER:

Trending

Subtitle:
Live NSE market movers and AI-assisted discovery.

CONTROLS:

- Top Gainers
- Top Losers
- Live status
- Last updated
- AI Best Pick
- Refresh

Preserve existing behavior.

SUMMARY CARDS:

Where supported by existing data:

- Market movers
- Top percentage gain
- AI highlighted stocks
- Last updated time

DESKTOP TABLE:

Preserve existing fields:

- Rank
- Symbol
- LTP
- Percentage change
- Created
- Modified
- Open
- Previous close
- Day high
- Day low
- Upper circuit
- Lower circuit
- VWAP
- Volume
- Turnover
- Market capitalization
- Reason

Use:

- Green positive percentages
- Red negative percentages
- AI recommendation indicators
- Clear stock symbols
- Aligned numeric columns
- Compact readable rows
- Subtle hover effects
- Responsive scrolling
- Existing sorting/filtering behavior

Do not remove existing fields.

Use optional column visibility controls if useful.

MOBILE:

Convert desktop table rows into stock cards.

Prioritize:

- Symbol
- LTP
- Percentage change
- AI signal

Use expandable details for secondary metrics.

Preserve all existing data.


==================================================
10. STOCK INSIGHTS PAGE
==================================================

Redesign the existing Stock Insights page.

First inspect its actual functionality.

Preserve all existing analysis features.

Use a modern analytical dashboard layout.

Suggested presentation where supported:

- Stock search
- Stock summary
- Current price
- Percentage movement
- Fundamental information
- Technical indicators
- AI insights
- Existing charts
- Existing recommendation explanations

Use reusable analysis cards.

Use consistent metric components.

Use clean chart containers.

DESKTOP:

Use a responsive multi-column layout.

MOBILE:

Stack analysis cards vertically.

Ensure charts resize correctly.

Do not modify existing stock analysis formulas.

Do not invent financial metrics.

Do not introduce unsupported recommendations.


==================================================
11. INTRADAY STOCKS PAGE
==================================================

Redesign the existing Intraday Stocks page.

Inspect existing:

- Intraday filters
- Stock rankings
- Momentum indicators
- Signal categories
- Price information
- Trading volume
- Existing charts
- AI analysis

Use the reference image as the visual direction.

Suggested layout:

HEADER:
Intraday Stocks

FILTER BAR:
Existing intraday filters.

SUMMARY:
Existing intraday statistics.

MAIN CONTENT:
Modern stock ranking table or cards.

Use visual signal indicators.

Examples where supported:

- COILING
- IMMINENT
- BULLISH
- BEARISH

Do not introduce unsupported signal categories.

Do not invent confidence percentages.

Preserve existing scoring algorithms.

MOBILE:

Use stacked stock signal cards.

Ensure all important values remain accessible.


==================================================
12. AUTO TRADING PAGE
==================================================

Redesign the existing Auto Trading page.

Use the provided Auto Trading design reference.

HEADER:

Auto Trading

STATUS:

- Paper/live mode
- Scheduler status

ACTIONS:

- Refresh
- Run cycle now

SUMMARY CARDS:

- Total realized P&L
- Open positions
- Trades today
- Capital per trade

TRADING CONFIGURATION:

Display supported settings:

- Trading mode
- Capital per trade
- Stop loss
- Target
- Maximum trades per day

BROKER CONNECTION:

Preserve existing Upstox integration.

Provide clean token management UI.

Never display sensitive credentials.

Do not introduce insecure token storage.

TRADES:

DESKTOP:
Professional trading table.

MOBILE:
Individual trade cards.

Preserve:

- Symbol
- Status
- Quantity
- Entry
- Stop loss
- Target
- Exit
- P&L
- Entry time
- Exit time
- Signal
- Reason

CRITICAL:

DO NOT CHANGE:

- Trading execution
- Order placement
- Scheduler behavior
- Paper trading logic
- Live trading logic
- Risk calculations
- P&L calculations
- Upstox API integration

Do not automatically trigger trades.

Do not enable live trading automatically.

Preserve all existing safeguards.


==================================================
13. UPCOMING RESULTS PAGE
==================================================

Redesign Upcoming Results.

Use a modern earnings calendar layout.

Inspect existing functionality first.

Suggested layout:

- Page header
- Existing date filters
- Results calendar
- Upcoming company results
- Existing status information
- Company details

DESKTOP:

Use a calendar and results list layout
where supported.

MOBILE:

Use stacked result cards.

Preserve:

- Company names
- Result dates
- Existing filters
- Existing status fields
- Existing data sources

Do not invent result dates.

Do not introduce unsupported financial information.


==================================================
14. IPOS PAGE
==================================================

Redesign the IPOs page.

Use the attached reference image.

Inspect existing IPO fields and functionality.

Suggested sections where supported:

- Upcoming IPOs
- Open IPOs
- Closed IPOs

IPO CARDS:

Display available information such as:

- Company name
- IPO status
- Price band
- Issue size
- Opening date
- Closing date
- Subscription information
- Listing information

DESKTOP:

Use responsive IPO cards and tables.

MOBILE:

Use stacked IPO cards.

Preserve existing IPO data.

Do not invent IPO information.

Do not introduce unsupported application actions.


==================================================
15. SECTOR ROTATION PAGE
==================================================

Redesign Sector Rotation.

Use the reference image.

Inspect existing sector analysis functionality.

Suggested sections:

- Sector performance summary
- Sector ranking
- Sector momentum
- Existing sector charts
- Existing comparison filters

Use:

- Green positive performance
- Red negative performance
- Sector performance cards
- Existing sector data
- Responsive charts
- Clear comparison tables

DESKTOP:

Use sector cards and analytical tables.

MOBILE:

Use stacked sector cards.

Preserve existing calculations.

Do not change sector ranking logic.


==================================================
16. REPORT PAGE
==================================================

Redesign the existing Report page.

Inspect all existing report functionality.

Preserve:

- Report types
- Date filters
- Existing analytics
- Report tables
- Export/download actions
- Existing calculations

Suggested layout:

- Page header
- Filter toolbar
- Report summary cards
- Existing charts
- Report table
- Export actions

DESKTOP:

Use an analytical dashboard layout.

MOBILE:

Use responsive cards and compact controls.

Do not change report generation logic.

Do not change exported data formats.

Do not remove existing report fields.


==================================================
17. GUIDE PAGE
==================================================

Redesign the Guide page.

Preserve all existing guide content.

Suggested presentation:

- Searchable guide content if supported
- Category navigation
- Help cards
- Step-by-step instructions
- FAQ sections
- Existing documentation links

Use:

- Clear typography
- Readable content widths
- Consistent spacing
- Reusable information cards
- Expandable sections where appropriate

DESKTOP:

Use a structured documentation layout.

MOBILE:

Use a single-column reading layout.

Do not remove or rewrite existing instructions
unless necessary for formatting.


==================================================
18. RESPONSIVE DESIGN REQUIREMENTS
==================================================

Support:

320px
375px
430px
768px
1024px
1440px
1920px

MOBILE:
320px to 767px

TABLET:
768px to 1023px

DESKTOP:
1024px and above

MOBILE REQUIREMENTS:

- Compact header
- Bottom navigation
- Stacked cards
- Responsive forms
- Expandable details
- Comfortable touch targets
- Readable financial values
- Proper chart resizing

TABLET REQUIREMENTS:

- Adaptive navigation
- Flexible card grids
- Responsive tables

DESKTOP REQUIREMENTS:

- Persistent sidebar
- Multi-column cards
- Professional financial tables
- Horizontal toolbars

Avoid:

- Horizontal page overflow
- Overlapping elements
- Clipped tables
- Tiny text
- Unusable buttons
- Excessive scrolling caused by poor layout

Do not create duplicate business logic for mobile.

Use shared responsive components.


==================================================
19. FINANCIAL DATA PRESENTATION
==================================================

Financial data must be easy to read.

Use:

- Tabular numeric fonts
- Right-aligned numeric values
- Consistent decimal formatting
- Indian currency formatting
- Percentage formatting
- Green positive indicators
- Red negative indicators
- Clear status labels
- Proper empty-value placeholders

Do not modify numerical values.

Do not change calculation precision.

Do not change stock scoring formulas.

Preserve existing data formatting requirements.


==================================================
20. ACCESSIBILITY
==================================================

Implement:

- Semantic HTML
- Keyboard navigation
- Visible focus indicators
- Accessible buttons
- Accessible form labels
- Proper contrast
- Loading states
- Error states
- Disabled states
- Responsive dialogs
- Appropriate ARIA attributes

Do not rely only on colors to communicate status.

Respect reduced-motion preferences.


==================================================
21. PERFORMANCE AND CODE QUALITY
==================================================

Avoid unnecessary dependencies.

Reuse existing libraries where appropriate.

Do not introduce a new UI framework without
a strong technical reason.

Optimize:

- Component rendering
- CSS organization
- Responsive layouts
- Large table rendering
- Asset loading
- Bundle size

Remove obsolete code after migration.

Avoid excessive abstraction.

Follow existing project conventions.

Keep components maintainable.


==================================================
22. PRESERVE ALL EXISTING FUNCTIONALITY
==================================================

THIS IS THE HIGHEST PRIORITY.

Do not break:

- Existing APIs
- Backend communication
- Authentication
- Stock data retrieval
- Stock scoring
- AI recommendations
- AI model selection
- Intraday analysis
- Trading execution
- Paper trading
- Live trading
- Scheduler
- Upstox integration
- IPO data
- Upcoming results data
- Sector analysis
- Report generation
- Export functionality
- Filters
- Search
- Sorting
- Navigation
- Existing settings

Preserve existing API contracts.

Preserve event handlers.

Preserve state management.

Do not rewrite backend logic.

Do not change business rules.

If a business logic change is genuinely necessary,
report it separately before implementing it.


==================================================
23. IMPLEMENTATION PLAN
==================================================

Implement in phases.

PHASE 1:
Analyze project structure and all nine pages.

PHASE 2:
Audit existing CSS and shared components.

PHASE 3:
Create centralized design tokens.

PHASE 4:
Create the new global styling architecture.

PHASE 5:
Build reusable UI components.

PHASE 6:
Implement desktop application shell.

PHASE 7:
Implement mobile navigation.

PHASE 8:
Redesign Trending.

PHASE 9:
Redesign Stock Insights.

PHASE 10:
Redesign Intraday Stocks.

PHASE 11:
Redesign Auto Trading.

PHASE 12:
Redesign Upcoming Results.

PHASE 13:
Redesign IPOs.

PHASE 14:
Redesign Sector Rotation.

PHASE 15:
Redesign Report.

PHASE 16:
Redesign Guide.

PHASE 17:
Remove obsolete CSS.

PHASE 18:
Validate desktop and mobile layouts.

PHASE 19:
Run builds and tests.

PHASE 20:
Fix introduced issues.

IMPORTANT:

Complete all nine pages.

Do not stop after redesigning one page.

Keep the application functional throughout migration.

Use the attached reference image consistently.


==================================================
24. TESTING AND VALIDATION
==================================================

Test every page at:

320px
375px
430px
768px
1024px
1440px
1920px

Verify:

- All nine routes load
- Sidebar works
- Mobile navigation works
- Buttons work
- Forms work
- Filters work
- Search works
- Sorting works
- API calls remain unchanged
- Trading controls behave correctly
- Stock calculations remain unchanged
- AI recommendations remain functional
- Reports work
- Exports work
- No horizontal overflow
- No overlapping elements
- No broken imports
- No conflicting CSS
- No console errors introduced

Run existing:

- Build commands
- Lint checks
- Type checks
- Unit tests
- Integration tests

Use available browser testing tools
to inspect the rendered application.

Compare each page with the attached reference.

Fix visual inconsistencies.

Do not claim tests passed unless executed.


==================================================
25. FINAL DELIVERABLE
==================================================

Implement changes directly in the existing codebase.

Do not provide only suggestions or mockups.

After implementation, provide:

1. Summary of all nine redesigned pages
2. New shared components
3. New CSS architecture
4. Modified files
5. Removed legacy CSS files
6. Desktop responsiveness summary
7. Mobile responsiveness summary
8. Build and test results
9. Remaining issues, if any

FINAL SUCCESS CRITERIA:

The entire StockSense application must look
like one cohesive premium fintech platform.

All nine pages must follow the same design language.

Desktop and mobile layouts must be properly designed.

CSS must be centralized, reusable, and maintainable.

Common components must be reused across pages.

No unnecessary duplicate CSS should remain.

All existing functionality must continue working.

MOST IMPORTANT:

DO NOT JUST UPDATE EXISTING CSS.

REWRITE AND RESTRUCTURE THE COMPLETE FRONTEND
PRESENTATION ARCHITECTURE USING COMMON CSS,
REUSABLE COMPONENTS, AND A CENTRALIZED DESIGN SYSTEM.

The attached nine-page reference image defines
the visual direction.

Implement the redesign throughout the project.
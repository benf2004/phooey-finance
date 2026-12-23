---
name: phooey! budget
description: A household budget with a white canvas, cobalt accents, compact tables and understated charts.
colors:
  blue: "#2056d9"
  tint: "#eef4ff"
  ink: "#152238"
  muted: "#57667b"
  paper: "#ffffff"
  canvas: "#f8fafd"
  line: "#dce2eb"
  red: "#ac2b28"
  positive: "#107452"
  cash: "#3165e2"
  credit: "#7647c2"
  asset: "#07826c"
  loan: "#b65a12"
typography:
  headline: { fontFamily: "DM Sans, sans-serif", fontSize: "30px", fontWeight: 650, letterSpacing: "-0.04em" }
  title: { fontFamily: "DM Sans, sans-serif", fontSize: "18px", fontWeight: 650, letterSpacing: "-0.025em" }
  body: { fontFamily: "DM Sans, sans-serif", fontSize: "14px", fontWeight: 400, lineHeight: 1.4 }
  table: { fontFamily: "DM Sans, sans-serif", fontSize: "13.5px", fontWeight: 400 }
  label: { fontFamily: "DM Sans, sans-serif", fontSize: "12px", fontWeight: 550 }
rounded:
  track: "2px"
  control: "4px"
  group: "6px"
  dialog: "8px"
spacing:
  icon: "8px"
  stack: "14px"
  workspace: "32px"
components:
  primary: { backgroundColor: "{colors.blue}", textColor: "{colors.paper}", rounded: "{rounded.control}", padding: "10px 15px" }
  secondary: { backgroundColor: "{colors.paper}", textColor: "{colors.ink}", rounded: "{rounded.control}", padding: "9px 13px" }
  danger: { backgroundColor: "{colors.red}", textColor: "{colors.paper}", rounded: "{rounded.control}", padding: "10px 15px" }
  quiet: { textColor: "{colors.blue}", padding: "8px 0" }
  input: { backgroundColor: "{colors.paper}", textColor: "{colors.ink}", rounded: "{rounded.control}", padding: "9px 10px" }
  navigation: { textColor: "{colors.muted}", padding: "10px 12px", rounded: "{rounded.control}" }
  track: { height: "4px", rounded: "{rounded.track}", width: "100%" }
---

# phooey! budget design system

## Overview

A household can read what remains for the current period, compare categories and open the purchases behind an amount. Fine rules keep related figures together on one white surface.

The existing phooey! wordmark anchors the navigation. Category bars accompany the exact amounts so a quick scan and a detailed check use the same rows.

**Key Characteristics**

- Cobalt actions and remaining balance
- Compact tables with aligned figures
- Thin spending bars beneath category names

## Colors

Cobalt draws attention to actions, linked amounts, focus and the remaining total. Use the pale tint on hover and for notices. Use red for expenses, errors, overspending and destructive actions. Use green for income and refunds. Include signs and type labels so amounts remain clear without color. Transfers use neutral ink.

Use ink on paper for amounts and muted slate for supporting text. The cool canvas separates navigation and table headers from the register.

Category icons use distinct colors on lightly tinted circles. Carry the same colors through transaction entry, lists, reports and the donut chart. Use a local logo or a stable colored initial for each payee.

## Typography

Use DM Sans with tabular numerals throughout. Page and section headings share a 650 weight. Budget totals use weight 600 and scale from 23px to 29px on desktop. Table labels sit one step below the figures they describe.

## Layout

A sticky 222px sidebar collapses to a 66px icon column beside a centered workspace up to 1550px wide. Budget remembers this choice on each device. Four totals share a ruled strip. The activity column takes 30% of the grid with a 286px minimum.

At 1140px and below, activity follows the table. At 850px the menu moves above the content and totals form two columns. At 610px the dashboard nests target and rollover beneath each category. At 380px totals shrink to 20px and side margins to 12px.

## Elevation & Depth

Use 1px rules between rows and sections. Only dialogs cast a shadow (`0 10px 55px #15223826`) over a translucent ink backdrop.

## Shapes

Keep rows square. Round the edges of tracks slightly, controls a little more and dialogs most.

## Components

- **Actions** use filled cobalt for the primary task, outlined white for secondary actions and underlined text on hover for quiet links. Filled buttons darken on hover. Disabled controls fade to 56% opacity.
- **Dialogs** open with the essential fields. Use up to 680px for editing and 880px for two-column transactions. Keep optional fields easy to reveal and keep actions visible if content grows beyond the viewport.
- **Fields** place the label 5px above the control. Errors use a pale red background and a 3px red left border. Keyboard focus uses a 2px cobalt outline with a 3px offset.
- **Connections** separates bank sync from assistant access. Use one muted inline warning beside the bank status when the latest sync reports the same issue. Keep failed actions and retry controls visible. Show permissions in plain language and keep activity logs collapsed until opened.
- **Searchable fields** show the ledger icon on the left and a chevron on the right. A check marks the selection. Category children are indented and search results include the parent path. Show currency beside each account. Keep the create action visible when results scroll.
- **Transaction drafts** keep the amount, date, and account in view during inline creation on larger screens. On small screens the creation fields occupy the same dialog. Return focus to the originating field. Save new entries with the transaction.
- **Transactions** use 36px desktop rows with one line per entry. Keep Date, Category, Amount, Base amount, Account, Payee, Note and Tags in that order by default. On phones, keep the date, category icon, amount and payee visible. Open the row for details.
- **Navigation** pairs labels with line icons. A pale blue fill and heavier cobalt label mark the current view.
- **Spending rows** align names left and amounts right. The bar below each name turns red when spending exceeds the budget. Organize holds category settings and the dated category tree. Outlined targets open the amount field. Underlined spending opens matching transactions with a return link. A chevron expands the balance calculation and any available money moves.

## Do's and Don'ts

### Do

- **Do** keep Spent and Left visible together on phones.
- **Do** preserve the signed amounts alongside activity dates.

### Don't

- **Don't** use a bar alone to communicate spending.
- **Don't** add shadows to individual totals or table rows.

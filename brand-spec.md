# phooey! portfolio

This is Ben Finch’s personal homepage. The greeting introduces Ben, the gallery links directly to his nine projects, and About me connects the work to his background, profiles and Ko-fi page.

## Design

The overhaul replaces the salmon background, pixel lettering and two fixed-width panels. The site still serves static HTML at the root of [www.phooey.foo](https://www.phooey.foo/). Keep the CNAME, title anchor and email address intact. Finance, Invoicer and Budget appear together at the start of the gallery. Native radio buttons switch between the illustrated grid and a compact list. Browsers without CSS `:has()` show the grid.

| Design choice | Level | Application |
| --- | --- | --- |
| Layout variety | 6/10 | A typographic introduction with blue punctuation, nine previews, then a short profile |
| Motion | 6/10 | The introductory wordmark responds to dragging and throwing. Reduced motion keeps direct dragging and skips the wobble and bounce. |
| Density | 5/10 | A title and a short description per project. The desktop grid has three rows of three. On tablets, Ben’s Notes spans the final row. Phones show one project per row. |
| Imagery | 8/10 | Original product screens and Ben’s avatar |
| Brand fidelity | 9/10 | Pair the softened phooey! wordmark with Nunito and keep the original product artwork |

### Palette and typography

Mist pairs a cool gray background with navy headings, slate blue punctuation and muted project backdrops. Midnight uses a navy canvas with a periwinkle accent on the punctuation, email button and selected layout. The homepage follows the system theme until a visitor uses the moon or sun button. When browser storage is available, the site remembers that choice under `phooey-theme`.

| Role | Mist | Midnight |
| --- | --- | --- |
| Canvas | `#f2f6fa` | `#121526` |
| Paper | `#fbfdff` | `#21253a` |
| Wordmark and headings | `#24344a` | `#f7f7fe` |
| Body | `#253241` | `#e9edff` |
| Secondary text | `#536173` | `#bac4dd` |
| Lines | `#d3dde8` | `#32394e` |
| Accent | `#789bbc` | `#aaacff` |

Nunito Black sets the greeting, section headings and project titles. The greeting scales up to 5.4rem. DM Sans sets the navigation, controls and body copy, which starts at 16px. Layout uses an 8px spacing scale, a 1120px content width and 12px preview corners. The screenshots and 3D letters cast soft shadows.

### Interactive wordmark

The header keeps the original tight spacing, connected o’s and curled y. The h has a softer shoulder and a gently curved top. The other straight strokes have lightly rounded corners. The seven meshes in the introduction use the original outlines. The base colors from left to right are `#fa416a`, `#ff822b`, `#ffcf24`, `#3bd7a3`, `#3595ff`, `#9859fb` and `#ff5474`.

`jelly.js` renders translucent meshes in WebGL 2. The centers let the page show through, while curved edges and glossy highlights are more opaque. Drag a letter to move it or flick to throw. The low-gravity simulation runs at 1.5× speed. Light hits make letters wobble in place. A strong throw can start a chain reaction, losing energy with each letter it knocks loose.

Loose letters bounce off one another, held letters, the logo, controls, links, project previews, the portrait and each visible line of text. Hits from either side and from below also count. Letters squeeze through the gaps between project columns and spring back to their full width as they exit. Letters that miss the other targets can fall to the bottom of the page.

Drag a letter near its original position to snap it back into place. Tap or press Enter to launch a letter or return it to the word. Arrow keys throw in a chosen direction. Refresh the page or press Escape to restore the word.

## Local assets

All paths below start at `assets/`. The page needs no build step or remote fonts. Use public examples when refreshing the preview images.

| Files | Source |
| --- | --- |
| `phooey-brand/phooey.svg`, `phooey-brand/phooey-dark.svg` | Lightly rounded versions of the original Finance wordmark for light mode and Midnight |
| `phooey-brand/icon.svg` | Original product icon from Finance’s `public/business/assets` directory |
| `phooey-brand/jelly.glb`, `phooey-brand/jelly.webp`, `phooey-brand/jelly-letters.webp` | Seven meshes based on the phooey! logo, a static render while loading or without JavaScript, and individually rendered letters for dragging without WebGL |
| `phooey-brand/dm-sans-latin.woff2`, `phooey-brand/DM-Sans-OFL.txt` | Finance’s `public/business/fonts` directory, including the SIL Open Font License |
| `phooey-brand/nunito-black.woff2`, `phooey-brand/Nunito-OFL.txt` | [Nunito Black](https://github.com/googlefonts/nunito) at weight 900, compressed to WOFF2 with its SIL Open Font License |
| `phooey-brand/finance.webp` | Year-to-date earnings chart from [Finance](https://getfinance.phooey.foo/) |
| `phooey-brand/invoice.webp`, `phooey-brand/invoicer.webp` | Sample invoice and payment statuses from [Invoicer](https://getinvoicer.phooey.foo/) |
| `phooey-brand/budget.webp` | Spending limits by category from [Budget](https://getbudget.phooey.foo/) |
| `jparty-brand/board.webp`, `jparty-brand/favicon.svg` | [JParty!](https://jparty.phooey.foo/) spectator screen running the app’s bundled sample game and the original web icon |
| `adsonbread-brand/wordmark.webp`, `adsonbread-brand/favicon.svg`, `adsonbread-brand/banner.webp` | [AdsOnBread](https://adsonbread.com/) public brand artwork and [example banner](https://adsonbread.com/advertisers) |
| `ai-prompt-genius-brand/icon.png`, `ai-prompt-genius-brand/popup.webp` | [AI Prompt Genius](https://www.aipromptgenius.app/) icon and popup crop from the project’s `screenshots/screenshot2.png`. This published example uses the older folder names. |
| `due-brand/icon.svg`, `due-brand/upcoming.webp`, `due-brand/dark.webp` | [Due](https://getdue.phooey.foo/) marketing icon and iPhone screenshots from the refreshed English set, cropped from `01-upcoming.png` and `07-dark.png` |
| `wormy-brand/icon.webp`, `wormy-brand/levels.webp` | [Squirmy Wormy](https://wormy.phooey.foo/) level selection screen and [app icon](https://wormy.phooey.foo/icons/ios/512.png) |
| `notes-brand/favicon.svg`, `notes-brand/merge-sort.webp` | [Ben’s Notes favicon](https://notes.phooey.foo/favicon.svg) and a screenshot of the [Merge Sort class note](https://notes.phooey.foo/past/winter-2024/cs-235/merge-sort/) |
| `ko-fi-brand/cup.png` | [Ko-fi cup](https://storage.ko-fi.com/cdn/cup-border.png) linking to [Ben’s support page](https://ko-fi.com/bennyfi) |
| `adsonbread-brand/linkedin.svg`, `adsonbread-brand/github.svg`, `adsonbread-brand/LICENSE` | [LinkedIn](https://adsonbread.com/img/social/linkedin.svg) and [GitHub](https://adsonbread.com/img/social/github.svg) icons from AdsOnBread, with the Bootstrap Icons MIT license |
| `ben.webp` | [Ben Finch’s GitHub profile](https://github.com/benf2004) avatar |

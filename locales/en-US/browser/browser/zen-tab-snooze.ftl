# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

tab-context-zen-snooze =
    .label = Snooze
    .accesskey = z

# $time (String) - When the tab comes back, already formatted, e.g. "18:00" or "Sat 09:00"
tab-context-zen-snooze-later-today =
    .label = Later today ({ $time })
tab-context-zen-snooze-this-evening =
    .label = This evening ({ $time })
tab-context-zen-snooze-tomorrow =
    .label = Tomorrow morning ({ $time })
tab-context-zen-snooze-weekend =
    .label = This weekend ({ $time })
tab-context-zen-snooze-next-week =
    .label = Next week ({ $time })
tab-context-zen-snooze-until-reopened =
    .label = Save for later

# $count (Number) - How many tabs were snoozed
# $time (String) - When they come back, already formatted
zen-tab-snooze-toast =
    { $count ->
        [one] Tab snoozed until { $time }
       *[other] { $count } tabs snoozed until { $time }
    }
# $count (Number) - How many tabs were saved
zen-tab-snooze-saved-toast =
    { $count ->
        [one] Tab saved for later in the Library
       *[other] { $count } tabs saved for later in the Library
    }
# $count (Number) - How many snoozed tabs came back
# $title (String) - The title of the first tab that came back
zen-tab-snooze-woke-toast =
    { $count ->
        [one] Snoozed tab is back: { $title }
       *[other] { $count } snoozed tabs are back
    }
zen-tab-snooze-failed-toast = Couldn’t snooze: the list of snoozed tabs could not be saved

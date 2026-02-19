# Manually Defined Issues

## Categories

- [TODO]: General items. Small changes or additions.
- [FEAT]: Medium updates. Significant changes or additions to functionality.
- [EPIC]: Large updates. These represent a signficant addition to the project, often in an entirely new direction.
- [BUG]: An error/warning or deviation from expected behavior that requires investigation and correction.

## Items

- [BUG]: Archive history should update as new pages are archived without having to reload the extension options page
- [TODO]: If an archive only contains the single "index.md" file, then it should be downloaded without being zipped even if zip mode is on.
- [TODO]: When downloading multiple files at once, if any of the downloads are cancelled then all remaining downloads should be as well
- [EPIC]: Rule wizard - a modal that guides the user through selecting elements to define their rules. It would be similar to how ad blockers can highlight elements as a user moves their cursor and can then help them define the capture pattern. It would start by inferring information and asking the user to confirm (things like title, numbering, etc.). Next, it would guide the user through the capture patterns. Then, it would show the user a preview of what would be captured to get their confirmation (same as in the popup after user clicks "Scan Page"). If the user confirms, it would add the rule to the rules list at the top and (if they were in auto mode) add the archive that was captured to show the user the preview to the archive queue.

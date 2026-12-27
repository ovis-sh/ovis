
/** The words of what is fetched after the first picture. */
;

const en = {
  selection: "Selection", quote: "Quote", quoteIt: "Quote it in your message", tooLong: "Too long to quote: shorten the message or the selection.", noQuote: "A command takes no quote.",
  comment: "Comment", commentOn: "Comment on the reply", addComment: "Add a comment", cancel: "Cancel", save: "Save", notKept: "This browser could not keep the comment.",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  side: "Side question", openSide: (question: string) => `Open side question: ${question}`, asking: "Asking the agent…", retold: "Asked with a summary", retoldWhy: "This agent cannot make a copy of its conversation, so a new one was asked that knows how this one ends.",
  addToMessage: "Add to message", fold: "Fold", close: "Close", moreActs: "More actions", followUp: "Ask a follow-up…", sendFollowUp: "Send follow-up", sideTooLong: "The side conversation does not fit in the box.",
  noSideFiles: "A side question can't carry files.", noSide: "Write your question after /btw.", longSide: "Too long for a side question: 4,000 characters at most.",
  asideFailed: { unsupported: "This agent can't take side questions.", no_conversation: "There's no saved conversation to ask about yet.", conversation: "The agent is in another conversation now. Ask again with /btw.", unsure: "It is not certain which conversation the agent is in right now. Try again in a moment.", busy: "Too many side questions at once. Try again in a moment.", too_slow: "No answer came in time.", failed: "The agent could not answer.", offline: "Couldn't reach this PC." },
  copyMarkdown: "Copy as markdown", copyPlain: "Copy as plain text", plain: "Plain text", copyMessage: "Copy message", copyTable: "Copy table as Markdown", copyCsv: "Copy table as CSV", notCopied: "Couldn't copy. Select the text and copy it manually.", yesterdayAt: (time: string) => `yesterday at ${time}`,
  picture: "Picture", pictureOf: (n: number, all: number) => all === 1 ? "Picture" : `Picture ${n} of ${all}`, diagram: "Diagram", enlarge: "Enlarge diagram", larger: "Zoom in", smaller: "Zoom out", fit: "Fit to screen", unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`,
  pages: "Artifacts", pagesOf: (n: number) => n === 1 ? "1 artifact" : `${n} artifacts`,
  plan: "Plan", behind: "Background tasks", planAndBehind: "Plan and background tasks", doneOf: (done: number, all: number) => `${done} of ${all} done`, run: (n: number) => n === 1 ? "1 background task" : `${n} background tasks`,
  noneRuns: "Nothing running right now", ended: (n: number) => `${n} recently ended`, states: { runs: "running", now: "running", open: "waiting", done: "done", failed: "failed", cancelled: "cancelled", lost: "lost", unknown: "state not known" },
  goLater: "They go with your next message, not with this one", goFirst: "They go first in your next message, each as a quote", removeComments: "Remove all comments", removeComment: "Remove comment",
  allSigns: (n: number) => `Show all ${n.toLocaleString()} characters`, stepIs: { done: "Done:", now: "In progress:", open: "To do:", dropped: "Cancelled:" }, answer: "Answer:",
  findInChat: "Search conversation", findPlaceholder: "Search messages and answers…", findsWhat: "Finds a word in what you wrote and in the answers, earlier messages included.", atLeast: (n: number) => `Type at least ${n} characters.`, searching: "Searching earlier messages…", you: "You", tryAgain: "Try again",
  searchedAll: "Searched the whole conversation.", newestFinds: (n: number) => `Showing the newest ${n} matches.`, noFinds: "No message or answer holds this.", searchFailed: "Couldn't search the conversation.", conversationGone: "The conversation was replaced while it was searched.", noRecord: "This conversation isn't saved anywhere Ovis can read, so it can't be searched.",
  olderFind: "Previous match", newerFind: "Next match", allFinds: "All matches", loadsEarlier: "Loading earlier messages…", notThere: "This message is no longer in the conversation.", earlierFailed: "Couldn't load the earlier messages.",
  openedPage: "Opened a page", usesBrowser: "Using a browser", showInOld: "Show in the old Ovis", copyPicture: "Copy image", pictureCopied: "Image copied.", pictureNotCopied: "The image could not be copied.", previousPicture: "Previous image", nextPicture: "Next image", putAway: "Dismiss",
}
;

export type Words = typeof en;
export const more = en;

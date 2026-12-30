//! ShellQuest module endpoints (Phase G).
//!
//! GET  /quests         -> built-in quest catalog grouped into tracks with the
//!                         user's progress (completions from quest_completions)
//! POST /quest/complete -> check an answer, record completion, award track XP
//!                         (quest_tracks is kept in sync)

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use validator::Validate;

use crate::auth::user_id_from_headers;
use crate::db::DbPool;
use crate::share::{validate_body, ApiError};

/// XP needed to level up a track.
const XP_PER_LEVEL: i64 = 30;

/// A question/answer pair returned by or stored for a generated quest.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedQuest {
    pub id: String,
    pub track: String,
    pub title: String,
    pub description: String,
    pub prompt: String,
    pub hint: Option<String>,
    pub level: i64,
    pub xp_reward: i64,
    pub answers: Vec<String>,
}

/// Request body for POST /quests/generate.
#[derive(Deserialize, Validate)]
pub struct GenerateRequest {
    #[validate(length(min = 1, max = 32, message = "track is required"))]
    pub track: String,
    #[validate(range(min = 1, max = 20, message = "count must be between 1 and 20"))]
    pub count: Option<usize>,
    #[validate(range(min = 1, max = 3, message = "level must be 1, 2, or 3"))]
    pub level: Option<i64>,
}

/// Response body for POST /quests/generate.
#[derive(Serialize)]
pub struct GenerateResponse {
    pub generated: Vec<GeneratedQuest>,
}

/// Result of LLM-based answer grading.
#[derive(Debug)]
struct GradeResult {
    correct: bool,
    feedback: String,
    confidence: f32,
}

struct TrackDef {
    name: &'static str,
    title: &'static str,
    description: &'static str,
}

struct QuestDef {
    id: &'static str,
    track: &'static str,
    level: i64,
    title: &'static str,
    description: &'static str,
    prompt: &'static str,
    hint: &'static str,
    xp_reward: i64,
    /// Accepted answers — compared after `normalize_answer`.
    answers: &'static [&'static str],
}

const TRACKS: [TrackDef; 16] = [
    TrackDef {
        name: "git",
        title: "Git & GitHub",
        description: "Version control commands every developer types daily.",
    },
    TrackDef {
        name: "linux",
        title: "Linux Essentials",
        description: "Navigate and inspect a Linux box without googling.",
    },
    TrackDef {
        name: "bash",
        title: "Bash Scripting",
        description: "Glue commands together into scripts.",
    },
    TrackDef {
        name: "python",
        title: "Python Basics",
        description: "The syntax you will use in labs, interviews and projects.",
    },
    TrackDef {
        name: "sql",
        title: "SQL Starter",
        description: "Query tables like a backend engineer.",
    },
    TrackDef {
        name: "javascript",
        title: "JavaScript Essentials",
        description: "The core language of the web — const, arrows and async.",
    },
    TrackDef {
        name: "typescript",
        title: "TypeScript Basics",
        description: "Add types to JavaScript so bugs fail at compile time.",
    },
    TrackDef {
        name: "web",
        title: "HTML & CSS",
        description: "Layout, accessibility and responsive building blocks.",
    },
    TrackDef {
        name: "react",
        title: "React Fundamentals",
        description: "Hooks, props and rendering the modern frontend way.",
    },
    TrackDef {
        name: "docker",
        title: "Docker & Containers",
        description: "Package apps so they run the same everywhere.",
    },
    TrackDef {
        name: "http",
        title: "HTTP & APIs",
        description: "Methods, status codes and headers behind every request.",
    },
    TrackDef {
        name: "regex",
        title: "Regex Basics",
        description: "Find patterns in text without writing loops.",
    },
    TrackDef {
        name: "dsa",
        title: "DSA Warm-up",
        description: "Complexity and data-structure basics for interviews.",
    },
    TrackDef {
        name: "networking",
        title: "Networking Basics",
        description: "DNS, ports and protocols — what actually happens on the wire.",
    },
    TrackDef {
        name: "vim",
        title: "Vim Survival Kit",
        description: "Edit files on any server without leaving the terminal.",
    },
    TrackDef {
        name: "security",
        title: "Web Security Basics",
        description: "The attacks every builder should know how to stop.",
    },
];

/// Human title for a track name (reused by the public share page payload).
pub(crate) fn track_title(track_name: &str) -> String {
    TRACKS
        .iter()
        .find(|t| t.name == track_name)
        .map(|t| t.title.to_string())
        .unwrap_or_else(|| track_name.to_string())
}

/// Human title for a quest id (reused by the public share page payload).
pub(crate) fn quest_title(quest_id: &str) -> String {
    QUESTS
        .iter()
        .find(|q| q.id == quest_id)
        .map(|q| q.title.to_string())
        .unwrap_or_else(|| quest_id.to_string())
}

/// XP needed to reach the next level for a track at `xp` (mirrors build_track).
pub(crate) fn xp_to_next_level(xp: i64) -> i64 {
    let current_level = 1 + xp / XP_PER_LEVEL;
    (current_level * XP_PER_LEVEL - xp).max(0)
}

const QUESTS: [QuestDef; 64] = [
    // ---- git ----
    QuestDef {
        id: "git-1",
        track: "git",
        level: 1,
        title: "Status check",
        description: "The first thing you type in any repo.",
        prompt: "Which command shows the working tree status, including staged and unstaged changes?",
        hint: "Two words: git + a word that means 'state'.",
        xp_reward: 10,
        answers: &["git status"],
    },
    QuestDef {
        id: "git-2",
        track: "git",
        level: 1,
        title: "Read the history",
        description: "See what happened in this repo.",
        prompt: "Which command prints the commit history in reverse-chronological order?",
        hint: "git + a 3-letter word for a record.",
        xp_reward: 10,
        answers: &["git log"],
    },
    QuestDef {
        id: "git-3",
        track: "git",
        level: 2,
        title: "Fetch without merging",
        description: "A classic interview question.",
        prompt: "Which command downloads new commits from a remote but does NOT touch your working branch?",
        hint: "git + a word that means 'go get' — don't confuse it with pull.",
        xp_reward: 15,
        answers: &["git fetch"],
    },
    QuestDef {
        id: "git-4",
        track: "git",
        level: 3,
        title: "Branch and switch",
        description: "Create a feature branch in one move.",
        prompt: "Which command creates a new branch called feature AND switches to it in a single step?",
        hint: "git switch -c feature (or the older git checkout -b feature).",
        xp_reward: 20,
        answers: &[
            "git checkout -b feature",
            "git switch -c feature",
            "git switch --create feature",
            "git checkout -b feature main",
        ],
    },
    // ---- linux ----
    QuestDef {
        id: "linux-1",
        track: "linux",
        level: 1,
        title: "Where am I?",
        description: "Orientation in the filesystem.",
        prompt: "Which command prints the current working directory?",
        hint: "Three letters: print working directory.",
        xp_reward: 10,
        answers: &["pwd"],
    },
    QuestDef {
        id: "linux-2",
        track: "linux",
        level: 1,
        title: "Hidden files too",
        description: "List everything, long format.",
        prompt: "Which command lists ALL files — including hidden dotfiles — in long format?",
        hint: "ls with two combined flags: one for 'all', one for 'long'.",
        xp_reward: 10,
        answers: &["ls -la", "ls -al", "ls -a -l", "ls -l -a", "ls -lah", "ls -alh"],
    },
    QuestDef {
        id: "linux-3",
        track: "linux",
        level: 2,
        title: "Tail a log",
        description: "Check the latest lines of a file.",
        prompt: "Which command prints the LAST 20 lines of system.log?",
        hint: "tail -n <N> <file>.",
        xp_reward: 15,
        answers: &["tail -n 20 system.log", "tail -20 system.log", "tail -n20 system.log"],
    },
    QuestDef {
        id: "linux-4",
        track: "linux",
        level: 3,
        title: "Search inside files",
        description: "Recursive grep across a project.",
        prompt: "Which command searches recursively for the word TODO inside the current directory?",
        hint: "grep -r <pattern> <path>.",
        xp_reward: 20,
        answers: &[
            "grep -r todo .",
            "grep -rn todo .",
            "grep -r todo *",
            "grep -rn todo *",
            "grep -ri todo .",
            "grep -r 'todo' .",
        ],
    },
    // ---- bash ----
    QuestDef {
        id: "bash-1",
        track: "bash",
        level: 1,
        title: "Make it executable",
        description: "Run your own script.",
        prompt: "Which command makes deploy.sh executable?",
        hint: "chmod ... deploy.sh",
        xp_reward: 10,
        answers: &["chmod +x deploy.sh", "chmod a+x deploy.sh"],
    },
    QuestDef {
        id: "bash-2",
        track: "bash",
        level: 1,
        title: "Loop over .txt files",
        description: "Shell globbing in a for-loop.",
        prompt: "Complete this loop header so variable f iterates over every .txt file in the current directory (include the trailing `do`): `for ___`",
        hint: "for f in *.txt; do",
        xp_reward: 10,
        answers: &["for f in *.txt; do"],
    },
    QuestDef {
        id: "bash-3",
        track: "bash",
        level: 2,
        title: "Exit code check",
        description: "Did the last command succeed?",
        prompt: "Which special variable holds the exit status of the last command in bash?",
        hint: "$ + a question mark.",
        xp_reward: 15,
        answers: &["$?", "echo $?"],
    },
    QuestDef {
        id: "bash-4",
        track: "bash",
        level: 3,
        title: "First argument",
        description: "Read script parameters.",
        prompt: "Which positional parameter holds the FIRST argument passed to a bash script?",
        hint: "$ + the number one.",
        xp_reward: 20,
        answers: &["$1", "echo $1", "${1}"],
    },
    // ---- python ----
    QuestDef {
        id: "python-1",
        track: "python",
        level: 1,
        title: "Loop over a range",
        description: "Counted for-loops.",
        prompt: "Which Python built-in generates a sequence of numbers for `for i in ___ (5):`?",
        hint: "One word, 5 letters.",
        xp_reward: 10,
        answers: &["range", "range(5)"],
    },
    QuestDef {
        id: "python-2",
        track: "python",
        level: 1,
        title: "Add to a list",
        description: "Appending values.",
        prompt: "Which list method adds a single item to the end of the list?",
        hint: "One word, 6 letters.",
        xp_reward: 10,
        answers: &["append", "append()", ".append()", "list.append()"],
    },
    QuestDef {
        id: "python-3",
        track: "python",
        level: 2,
        title: "The safe file dance",
        description: "Files that close themselves.",
        prompt: "Which keyword opens a file so it is closed automatically when the block ends?",
        hint: "4-letter keyword, as in `___ open('f') as f:`.",
        xp_reward: 15,
        answers: &["with"],
    },
    QuestDef {
        id: "python-4",
        track: "python",
        level: 3,
        title: "How long is it?",
        description: "Counting items.",
        prompt: "Which Python built-in returns the number of items in a list?",
        hint: "3 letters.",
        xp_reward: 20,
        answers: &["len", "len()", "len(list)", "len(mylist)"],
    },
    // ---- sql ----
    QuestDef {
        id: "sql-1",
        track: "sql",
        level: 1,
        title: "Fetch all rows",
        description: "Your first SELECT.",
        prompt: "Write the query that returns every column and every row from the table students.",
        hint: "SELECT ... FROM ...",
        xp_reward: 10,
        answers: &["select * from students", "select * from students;"],
    },
    QuestDef {
        id: "sql-2",
        track: "sql",
        level: 1,
        title: "Count the rows",
        description: "Aggregate basics.",
        prompt: "Which aggregate function returns the number of rows?",
        hint: "5 letters.",
        xp_reward: 10,
        answers: &["count", "count()", "count(*)"],
    },
    QuestDef {
        id: "sql-3",
        track: "sql",
        level: 2,
        title: "Filter groups",
        description: "WHERE vs HAVING.",
        prompt: "Which clause filters GROUPS after GROUP BY (as opposed to filtering rows with WHERE)?",
        hint: "6 letters, starts with H.",
        xp_reward: 15,
        answers: &["having"],
    },
    QuestDef {
        id: "sql-4",
        track: "sql",
        level: 3,
        title: "Combine tables",
        description: "Relational data at work.",
        prompt: "Which SQL keyword combines rows from two tables that share a matching key?",
        hint: "4 letters, usually followed by ON.",
        xp_reward: 20,
        answers: &["join", "inner join", "left join"],
    },
    // ---- javascript ----
    QuestDef {
        id: "javascript-1",
        track: "javascript",
        level: 1,
        title: "Constant binding",
        description: "Declare a value you won't reassign.",
        prompt: "Which keyword declares a block-scoped variable that cannot be reassigned?",
        hint: "5 letters, starts with c.",
        xp_reward: 10,
        answers: &["const"],
    },
    QuestDef {
        id: "javascript-2",
        track: "javascript",
        level: 1,
        title: "Strict equality",
        description: "No type coercion, no surprises.",
        prompt: "Which operator compares two values for equality WITHOUT type coercion?",
        hint: "Three equals signs.",
        xp_reward: 10,
        answers: &["===", "strict equality"],
    },
    QuestDef {
        id: "javascript-3",
        track: "javascript",
        level: 2,
        title: "Transform an array",
        description: "Functional array methods.",
        prompt: "Which array method returns a NEW array with a function applied to every element?",
        hint: "3 letters, used as arr.___(fn).",
        xp_reward: 15,
        answers: &["map", ".map", "map()", "array.map", "array.prototype.map"],
    },
    QuestDef {
        id: "javascript-4",
        track: "javascript",
        level: 3,
        title: "Wait for a promise",
        description: "Async/await syntax.",
        prompt: "Which keyword pauses an async function until a Promise settles?",
        hint: "5 letters.",
        xp_reward: 20,
        answers: &["await"],
    },
    // ---- typescript ----
    QuestDef {
        id: "typescript-1",
        track: "typescript",
        level: 1,
        title: "Type of text",
        description: "Primitive types.",
        prompt: "Which TypeScript primitive type describes a text value?",
        hint: "Same name as the JS String object, lowercase.",
        xp_reward: 10,
        answers: &["string", "string type"],
    },
    QuestDef {
        id: "typescript-2",
        track: "typescript",
        level: 1,
        title: "JSX file extension",
        description: "Where React + TS lives.",
        prompt: "Which file extension holds TypeScript code that uses JSX (React)?",
        hint: ".ts plus an x.",
        xp_reward: 10,
        answers: &[".tsx", "tsx", ".tsx extension"],
    },
    QuestDef {
        id: "typescript-3",
        track: "typescript",
        level: 2,
        title: "Optional field",
        description: "Interfaces with optional members.",
        prompt: "Which symbol after a property name marks it as optional in a TypeScript interface?",
        hint: "A single punctuation mark: name___: string",
        xp_reward: 15,
        answers: &["?", "question mark", "optional"],
    },
    QuestDef {
        id: "typescript-4",
        track: "typescript",
        level: 3,
        title: "Make it optional",
        description: "Utility types.",
        prompt: "Which built-in utility type turns every property of T into an optional property?",
        hint: "Partial<T>.",
        xp_reward: 20,
        answers: &["partial<t>", "partial", "partial()"],
    },
    // ---- web ----
    QuestDef {
        id: "web-1",
        track: "web",
        level: 1,
        title: "Flex container",
        description: "Modern layout, one line.",
        prompt: "Which CSS display value turns an element into a flex container?",
        hint: "display: ___;",
        xp_reward: 10,
        answers: &["flex", "display: flex", "display:flex"],
    },
    QuestDef {
        id: "web-2",
        track: "web",
        level: 1,
        title: "Describe an image",
        description: "Accessibility basics.",
        prompt: "Which HTML attribute gives an image a text alternative for screen readers?",
        hint: "Three letters.",
        xp_reward: 10,
        answers: &["alt", "alt attribute", "alt="],
    },
    QuestDef {
        id: "web-3",
        track: "web",
        level: 2,
        title: "Space inside the box",
        description: "Box model.",
        prompt: "Which CSS property adds space INSIDE an element's border?",
        hint: "Not margin.",
        xp_reward: 15,
        answers: &["padding", "padding property"],
    },
    QuestDef {
        id: "web-4",
        track: "web",
        level: 3,
        title: "Center with grid",
        description: "One-line centering.",
        prompt: "Which CSS property centers items both horizontally and vertically inside a grid container (set to `center`)?",
        hint: "place-items: ___;",
        xp_reward: 20,
        answers: &["place-items", "place-items: center", "place items"],
    },
    // ---- react ----
    QuestDef {
        id: "react-1",
        track: "react",
        level: 1,
        title: "Remember state",
        description: "The most-used hook.",
        prompt: "Which React hook returns a stateful value and a setter to update it?",
        hint: "use + State.",
        xp_reward: 10,
        answers: &["usestate", "usestate()", "react.usestate"],
    },
    QuestDef {
        id: "react-2",
        track: "react",
        level: 1,
        title: "Side effects",
        description: "Run code after render.",
        prompt: "Which React hook runs side effects after a component renders?",
        hint: "use + Effect.",
        xp_reward: 10,
        answers: &["useeffect", "useeffect()", "react.useeffect"],
    },
    QuestDef {
        id: "react-3",
        track: "react",
        level: 2,
        title: "List identity",
        description: "Stable list rendering.",
        prompt: "Which special prop must every item in a rendered list have so React can track it?",
        hint: "3 letters.",
        xp_reward: 15,
        answers: &["key", "key prop"],
    },
    QuestDef {
        id: "react-4",
        track: "react",
        level: 3,
        title: "Cache a calculation",
        description: "Performance hook.",
        prompt: "Which React hook caches the result of an expensive calculation between renders?",
        hint: "use + Memo.",
        xp_reward: 20,
        answers: &["usememo", "usememo()", "react.usememo"],
    },
    // ---- docker ----
    QuestDef {
        id: "docker-1",
        track: "docker",
        level: 1,
        title: "List containers",
        description: "See what is running.",
        prompt: "Which command lists all running containers?",
        hint: "docker ps.",
        xp_reward: 10,
        answers: &["docker ps", "docker container ls"],
    },
    QuestDef {
        id: "docker-2",
        track: "docker",
        level: 1,
        title: "Build an image",
        description: "From Dockerfile to image.",
        prompt: "Which command builds an image from the Dockerfile in the current directory and tags it myapp?",
        hint: "docker build -t myapp .",
        xp_reward: 10,
        answers: &[
            "docker build -t myapp .",
            "docker build --tag myapp .",
            "docker build . -t myapp",
            "docker build . --tag myapp",
        ],
    },
    QuestDef {
        id: "docker-3",
        track: "docker",
        level: 2,
        title: "Run detached",
        description: "Background containers.",
        prompt: "Which flag runs a container in detached (background) mode?",
        hint: "Single letter, as in docker run -___.",
        xp_reward: 15,
        answers: &["-d", "--detach", "d"],
    },
    QuestDef {
        id: "docker-4",
        track: "docker",
        level: 3,
        title: "Map a port",
        description: "Reach the container from your machine.",
        prompt: "Complete the flag that maps host port 8080 to container port 80: `docker run ___ myapp`",
        hint: "-p 8080:80",
        xp_reward: 20,
        answers: &["-p 8080:80", "--publish 8080:80", "-p 8080:80/tcp"],
    },
    // ---- http ----
    QuestDef {
        id: "http-1",
        track: "http",
        level: 1,
        title: "Create a resource",
        description: "HTTP verbs.",
        prompt: "Which HTTP method creates a new resource on the server?",
        hint: "4 letters.",
        xp_reward: 10,
        answers: &["post", "http post"],
    },
    QuestDef {
        id: "http-2",
        track: "http",
        level: 1,
        title: "Missing page",
        description: "Status codes.",
        prompt: "Which HTTP status code means 'Not Found'?",
        hint: "4xx.",
        xp_reward: 10,
        answers: &["404", "404 not found"],
    },
    QuestDef {
        id: "http-3",
        track: "http",
        level: 2,
        title: "Carry the token",
        description: "Auth headers.",
        prompt: "Which HTTP header carries a bearer token? Type the header name.",
        hint: "Authorization: Bearer <token>.",
        xp_reward: 15,
        answers: &["authorization", "authorization: bearer", "authorization header"],
    },
    QuestDef {
        id: "http-4",
        track: "http",
        level: 3,
        title: "Idempotent read",
        description: "Safe methods.",
        prompt: "Which HTTP method fetches a resource without changing server state and is safe to retry?",
        hint: "3 letters.",
        xp_reward: 20,
        answers: &["get", "http get"],
    },
    // ---- regex ----
    QuestDef {
        id: "regex-1",
        track: "regex",
        level: 1,
        title: "Any digit",
        description: "Character classes.",
        prompt: "Which regex shorthand matches any single digit 0-9?",
        hint: "Backslash followed by d.",
        xp_reward: 10,
        answers: &["\\d", "\\d+", "[0-9]", "digit"],
    },
    QuestDef {
        id: "regex-2",
        track: "regex",
        level: 1,
        title: "Start anchor",
        description: "Pin a match to the beginning.",
        prompt: "Which regex symbol anchors a match to the start of a line?",
        hint: "Looks like a tiny hat.",
        xp_reward: 10,
        answers: &["^", "caret"],
    },
    QuestDef {
        id: "regex-3",
        track: "regex",
        level: 2,
        title: "Zero or more",
        description: "Quantifiers.",
        prompt: "Which quantifier matches the preceding token zero or more times?",
        hint: "A star.",
        xp_reward: 15,
        answers: &["*", "star", "asterisk"],
    },
    QuestDef {
        id: "regex-4",
        track: "regex",
        level: 3,
        title: "Word boundary",
        description: "Match whole words only.",
        prompt: "Which regex escape matches a word boundary — so cat matches in 'my cat' but not in 'catalog'?",
        hint: "Backslash followed by b.",
        xp_reward: 20,
        answers: &["\\b", "b"],
    },
    // ---- dsa ----
    QuestDef {
        id: "dsa-1",
        track: "dsa",
        level: 1,
        title: "Hash map lookup",
        description: "Average-case complexity.",
        prompt: "What is the average time complexity of looking up a key in a hash map? (Big-O notation)",
        hint: "O(1).",
        xp_reward: 10,
        answers: &["o(1)", "constant", "constant time", "o(1) average"],
    },
    QuestDef {
        id: "dsa-2",
        track: "dsa",
        level: 1,
        title: "LIFO",
        description: "Last in, first out.",
        prompt: "Which data structure removes the most recently added item first (LIFO)?",
        hint: "Think of a stack of plates.",
        xp_reward: 10,
        answers: &["stack", "a stack"],
    },
    QuestDef {
        id: "dsa-3",
        track: "dsa",
        level: 2,
        title: "Binary search",
        description: "Divide and conquer.",
        prompt: "What is the worst-case time complexity of binary search on a sorted array? (Big-O notation)",
        hint: "O(log n).",
        xp_reward: 15,
        answers: &["o(log n)", "o(logn)", "log n", "o(log(n))", "o(log n) base 2"],
    },
    QuestDef {
        id: "dsa-4",
        track: "dsa",
        level: 3,
        title: "Level by level",
        description: "Tree traversal.",
        prompt: "Which traversal visits a binary tree level by level (top to bottom, left to right)?",
        hint: "Three-letter acronym — breadth-first search.",
        xp_reward: 20,
        answers: &[
            "bfs",
            "breadth first search",
            "breadth-first search",
            "level order",
            "level order traversal",
            "level-order traversal",
        ],
    },
    // ---- networking ----
    QuestDef {
        id: "networking-1",
        track: "networking",
        level: 1,
        title: "Resolve a name",
        description: "DNS lookups from the terminal.",
        prompt: "Which command looks up the IP address of a domain like google.com?",
        hint: "nslookup or dig.",
        xp_reward: 10,
        answers: &[
            "nslookup",
            "dig",
            "nslookup google.com",
            "dig google.com",
            "ping google.com",
        ],
    },
    QuestDef {
        id: "networking-2",
        track: "networking",
        level: 1,
        title: "Secure web port",
        description: "Well-known ports.",
        prompt: "Which port does HTTPS use by default?",
        hint: "4xx.",
        xp_reward: 10,
        answers: &["443", "port 443", "tcp 443"],
    },
    QuestDef {
        id: "networking-3",
        track: "networking",
        level: 2,
        title: "Encryption layer",
        description: "What sits under HTTPS.",
        prompt: "Which protocol provides the encryption layer underneath HTTPS?",
        hint: "TLS (older name: SSL).",
        xp_reward: 15,
        answers: &["tls", "ssl", "tls/ssl", "ssl/tls"],
    },
    QuestDef {
        id: "networking-4",
        track: "networking",
        level: 3,
        title: "This machine",
        description: "Loopback address.",
        prompt: "Which special IPv4 address always refers to the local machine?",
        hint: "127.x.x.x.",
        xp_reward: 20,
        answers: &["127.0.0.1", "localhost", "127.0.0.1 localhost"],
    },
    // ---- vim ----
    QuestDef {
        id: "vim-1",
        track: "vim",
        level: 1,
        title: "Quit without saving",
        description: "The classic escape.",
        prompt: "In Vim normal mode, which command quits WITHOUT saving?",
        hint: "Colon, q, bang.",
        xp_reward: 10,
        answers: &[":q", ":q!", ":quit", ":quit!"],
    },
    QuestDef {
        id: "vim-2",
        track: "vim",
        level: 1,
        title: "Save and quit",
        description: "Write and exit.",
        prompt: "In Vim normal mode, which command writes the file and exits?",
        hint: ":wq",
        xp_reward: 10,
        answers: &[":wq", ":x", ":wq!", "zz", ":wq! "],
    },
    QuestDef {
        id: "vim-3",
        track: "vim",
        level: 2,
        title: "Start typing",
        description: "Normal mode to insert mode.",
        prompt: "Which single key enters insert mode BEFORE the cursor?",
        hint: "One letter — think 'insert'.",
        xp_reward: 15,
        answers: &["i"],
    },
    QuestDef {
        id: "vim-4",
        track: "vim",
        level: 3,
        title: "Search forward",
        description: "Jump to a word.",
        prompt: "In Vim normal mode, which command searches forward for the word main?",
        hint: "/main",
        xp_reward: 20,
        answers: &["/main", "/ main"],
    },
    // ---- security ----
    QuestDef {
        id: "security-1",
        track: "security",
        level: 1,
        title: "Parameterized queries",
        description: "Stop injection at the source.",
        prompt: "Which attack is prevented by using parameterized queries in SQL?",
        hint: "SQL ___.",
        xp_reward: 10,
        answers: &["sql injection", "sqli", "sql injection attack"],
    },
    QuestDef {
        id: "security-2",
        track: "security",
        level: 1,
        title: "Password hashing",
        description: "Slow hashes win.",
        prompt: "Which hashing algorithm is deliberately slow and recommended for storing passwords?",
        hint: "Starts with b — or the newer argon2.",
        xp_reward: 10,
        answers: &["bcrypt", "argon2", "argon2id", "bcrypt/argon2"],
    },
    QuestDef {
        id: "security-3",
        track: "security",
        level: 2,
        title: "Script injection",
        description: "The most common web bug.",
        prompt: "Which web attack injects malicious JavaScript into pages viewed by other users?",
        hint: "Three-letter acronym.",
        xp_reward: 15,
        answers: &["xss", "cross-site scripting", "cross site scripting"],
    },
    QuestDef {
        id: "security-4",
        track: "security",
        level: 3,
        title: "Browser access policy",
        description: "Who may call your API?",
        prompt: "What is the name of the browser policy that controls which other origins may make requests to your API?",
        hint: "Three-letter acronym starting with C.",
        xp_reward: 20,
        answers: &["cors", "cross-origin resource sharing", "cross origin resource sharing"],
    },
];

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct QuestDto {
    pub id: String,
    pub title: String,
    pub description: String,
    pub prompt: String,
    pub hint: String,
    pub xp_reward: i64,
    pub level: i64,
    pub difficulty: String,
    pub recommended: bool,
    pub completed: bool,
}

#[derive(Serialize)]
pub struct TrackDto {
    pub track_name: String,
    pub title: String,
    pub description: String,
    pub current_level: i64,
    pub xp: i64,
    pub xp_to_next_level: i64,
    pub completed_count: usize,
    pub total_count: usize,
    pub mastery: String,
    pub next_difficulty: String,
    pub quests: Vec<QuestDto>,
}

#[derive(Serialize)]
pub struct QuestsResponse {
    pub tracks: Vec<TrackDto>,
    pub total_xp: i64,
    pub completed_total: usize,
    pub quests_total: usize,
}

#[derive(Deserialize, Validate)]
pub struct CompleteRequest {
    #[validate(length(min = 1, max = 64, message = "quest_id is required (max 64 characters)"))]
    pub quest_id: String,
    #[validate(length(max = 500, message = "answer must be at most 500 characters"))]
    pub answer: String,
}

#[derive(Serialize)]
pub struct CompleteResponse {
    pub correct: bool,
    pub already_completed: bool,
    pub xp_gained: i64,
    pub level_up: bool,
    pub message: String,
    pub hint: Option<String>,
    pub track: TrackDto,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Lowercase, collapse whitespace, strip surrounding quotes/backticks and
/// trailing sentence punctuation so small typing differences don't matter.
fn normalize_answer(input: &str) -> String {
    let collapsed = input
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut s = collapsed.as_str();
    loop {
        let before = s;
        s = s
            .trim_matches(|c: char| {
                c == '`' || c == '"' || c == '\'' || c == '.' || c == ';' || c == '!'
            })
            .trim();
        if s == before {
            break;
        }
    }
    s.to_string()
}

fn difficulty_label(level: i64) -> &'static str {
    match level {
        ..=1 => "Beginner",
        2 => "Intermediate",
        _ => "Advanced",
    }
}

fn track_mastery_label(completed: usize, total: usize) -> &'static str {
    if total == 0 || completed == 0 {
        "Unstarted"
    } else if completed >= total {
        "Mastered"
    } else if completed * 2 >= total {
        "Proficient"
    } else {
        "Warming up"
    }
}

fn scaled_xp_reward(base: i64, quest_level: i64, track_level: i64) -> i64 {
    let bonus = if quest_level > track_level {
        5
    } else if quest_level == track_level && track_level >= 2 {
        3
    } else {
        0
    };
    base + bonus
}

async fn load_track(db: &DbPool, user_id: &str, track: &TrackDef) -> Result<TrackDto, ApiError> {
    let mut rows = db
        .query(
            "SELECT quest_id, xp FROM quest_completions WHERE user_id = ?1 AND track = ?2",
            libsql::params![user_id.to_string(), track.name.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load quest completions", e))?;

    let mut completed_ids: Vec<String> = Vec::new();
    let mut xp: i64 = 0;
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read quest completion", e))?
    {
        completed_ids.push(row.get::<String>(0).unwrap_or_default());
        xp += row.get::<i64>(1).unwrap_or(0);
    }

    let current_level = 1 + xp / XP_PER_LEVEL;
    let xp_to_next_level = (current_level * XP_PER_LEVEL - xp).max(0);

    let mut quests: Vec<QuestDto> = QUESTS
        .iter()
        .filter(|q| q.track == track.name)
        .map(|q| {
            let completed = completed_ids.iter().any(|c| c == q.id);
            QuestDto {
                id: q.id.to_string(),
                title: q.title.to_string(),
                description: q.description.to_string(),
                prompt: q.prompt.to_string(),
                hint: q.hint.to_string(),
                xp_reward: scaled_xp_reward(q.xp_reward, q.level, current_level),
                level: q.level,
                difficulty: difficulty_label(q.level).to_string(),
                recommended: false,
                completed,
            }
        })
        .collect();

    // Rotate active/unseen quests first, sorted by difficulty matching the user's current level.
    quests.sort_by_key(|q| (q.completed, (q.level - current_level).abs(), q.level));
    if let Some(first_incomplete) = quests.iter_mut().find(|q| !q.completed) {
        first_incomplete.recommended = true;
    }

    let completed_count = quests.iter().filter(|q| q.completed).count();
    let total_count = quests.len();
    let next_difficulty = quests
        .iter()
        .find(|q| !q.completed)
        .map(|q| q.difficulty.clone())
        .unwrap_or_else(|| "Mastered".to_string());

    Ok(TrackDto {
        track_name: track.name.to_string(),
        title: track.title.to_string(),
        description: track.description.to_string(),
        current_level,
        xp,
        xp_to_next_level,
        completed_count,
        total_count,
        mastery: track_mastery_label(completed_count, total_count).to_string(),
        next_difficulty,
        quests,
    })
}

/// Keep quest_tracks in sync (update-first, insert when missing).
async fn sync_quest_track(
    db: &DbPool,
    user_id: &str,
    track_name: &str,
    current_level: i64,
    xp: i64,
) -> Result<(), ApiError> {
    let updated = db
        .execute(
            "UPDATE quest_tracks SET current_level = ?1, xp = ?2 WHERE user_id = ?3 AND track_name = ?4",
            libsql::params![current_level, xp, user_id.to_string(), track_name.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to update quest track", e))?;

    if updated == 0 {
        let id = Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO quest_tracks (id, user_id, track_name, current_level, xp) VALUES (?1, ?2, ?3, ?4, ?5)",
            libsql::params![id, user_id.to_string(), track_name.to_string(), current_level, xp],
        )
        .await
        .map_err(|e| ApiError::internal("failed to insert quest track", e))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// LLM generation & grading
// ---------------------------------------------------------------------------

async fn try_generate_llm_quests(
    track: &str,
    count: usize,
    level: i64,
) -> Vec<GeneratedQuest> {
    let llm = crate::llm::LLM::from_env();
    if !llm.is_available() {
        return Vec::new();
    }
    let prompt = format!(
        "Generate {count} ShellQuest questions for the track \"{track}\" at level {level} difficulty. \
         Return ONLY a JSON array of objects with keys: \
         \"title\" (short name, max 40 chars), \
         \"description\" (one sentence), \
         \"prompt\" (the question, max 200 chars), \
         \"hint\" (optional, max 120 chars), \
         \"answers\" (array of 2-5 accepted answer strings), \
         \"xp_reward\" (integer 10-25). \
         Keep questions practical and command/tool-focused.",
    );
    let Some(arr) = llm.generate_json_array(&prompt).await else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for v in arr {
        let id = Uuid::new_v4().to_string();
        out.push(GeneratedQuest {
            id,
            track: track.to_string(),
            title: v.get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled")
                .to_string(),
            description: v.get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            prompt: v.get("prompt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            hint: v.get("hint")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            level,
            xp_reward: v.get("xp_reward")
                .and_then(|v| v.as_i64())
                .unwrap_or(10),
            answers: v.get("answers")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default(),
        });
    }
    out
}

/// Grade a user answer using the LLM, with exact-match fallback.
async fn grade_answer(
    quest: &GeneratedQuest,
    user_answer: &str,
) -> GradeResult {
    // Fast path: exact match via normalize_answer (no LLM call needed)
    let normalized = normalize_answer(user_answer);
    let exact_match = quest
        .answers
        .iter()
        .any(|a| normalize_answer(a) == normalized);
    if exact_match {
        return GradeResult {
            correct: true,
            feedback: "Correct!".to_string(),
            confidence: 1.0,
        };
    }

    // LLM path: ask the configured LLM provider to judge semantic correctness
    let llm = crate::llm::LLM::from_env();
    if !llm.is_available() {
        return GradeResult {
            correct: false,
            feedback: "Not quite — try again.".to_string(),
            confidence: 0.0,
        };
    }
    let prompt = format!(
        "You are grading a ShellQuest answer. \
         Question: {prompt} \
         Accepted answers (reference): {answers} \
         User's answer: {user_answer} \
         Is the user's answer correct? Consider equivalent phrasing, synonyms, and partial credit. \
         Return ONLY JSON: {{\"correct\": true/false, \"feedback\": \"short explanation\", \"confidence\": 0.0-1.0}}",
        prompt = quest.prompt,
        answers = quest.answers.join(", "),
        user_answer = user_answer
    );
    let Some(parsed) = llm.generate_json(&prompt).await else {
        return GradeResult {
            correct: false,
            feedback: "Not quite — try again.".to_string(),
            confidence: 0.0,
        };
    };
    let correct = parsed.get("correct").and_then(|v| v.as_bool()).unwrap_or(false);
    let feedback = parsed
        .get("feedback")
        .and_then(|v| v.as_str())
        .unwrap_or("Not quite — try again.")
        .to_string();
    let confidence = parsed
        .get("confidence")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.5) as f32;
    GradeResult {
        correct,
        feedback,
        confidence,
    }
}

// ---------------------------------------------------------------------------
// DB helpers for generated quests
// ---------------------------------------------------------------------------

async fn save_generated_quests(
    db: &DbPool,
    user_id: &str,
    quests: &[GeneratedQuest],
) -> Result<(), ApiError> {
    for q in quests {
        let id = &q.id;
        db.execute(
            "INSERT INTO quests (id, user_id, track, title, description, prompt, hint, level, xp_reward, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'generated')",
            libsql::params![
                id,
                user_id.to_string(),
                q.track.clone(),
                q.title.clone(),
                q.description.clone(),
                q.prompt.clone(),
                q.hint.clone().unwrap_or_default(),
                q.level,
                q.xp_reward,
            ],
        )
        .await
        .map_err(|e| ApiError::internal("failed to insert generated quest", e))?;

        for (idx, ans) in q.answers.iter().enumerate() {
            db.execute(
                "INSERT INTO quest_answers (id, quest_id, answer_text) VALUES (?1, ?2, ?3)",
                libsql::params![
                    format!("{}-{}", id, idx),
                    id,
                    ans.clone(),
                ],
            )
            .await
            .map_err(|e| ApiError::internal("failed to insert quest answer", e))?;
        }
    }
    Ok(())
}

async fn load_generated_quests_for_track(
    db: &DbPool,
    user_id: &str,
    track: &str,
) -> Result<Vec<GeneratedQuest>, ApiError> {
    let mut rows = db
        .query(
            "SELECT id, title, description, prompt, hint, level, xp_reward FROM quests WHERE user_id = ?1 AND track = ?2 AND source = 'generated'",
            libsql::params![user_id.to_string(), track.to_string()],
        )
        .await
        .map_err(|e| ApiError::internal("failed to load generated quests", e))?;

    let mut out = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| ApiError::internal("failed to read generated quest", e))?
    {
        let id: String = row.get::<String>(0).unwrap_or_default();
        let title: String = row.get::<String>(1).unwrap_or_default();
        let description: String = row.get::<String>(2).unwrap_or_default();
        let prompt: String = row.get::<String>(3).unwrap_or_default();
        let hint: Option<String> = row.get::<Option<String>>(4).ok().flatten();
        let level: i64 = row.get::<i64>(5).unwrap_or(1);
        let xp_reward: i64 = row.get::<i64>(6).unwrap_or(10);

        // Load answers
        let mut ans_rows = db
            .query(
                "SELECT answer_text FROM quest_answers WHERE quest_id = ?1",
                libsql::params![id.clone()],
            )
            .await
            .map_err(|e| ApiError::internal("failed to load quest answers", e))?;
        let mut answers = Vec::new();
        while let Some(ans_row) = ans_rows
            .next()
            .await
            .map_err(|e| ApiError::internal("failed to read quest answer", e))?
        {
            if let Ok(ans) = ans_row.get::<Option<String>>(0) {
                if let Some(a) = ans {
                    answers.push(a);
                }
            }
        }

        out.push(GeneratedQuest {
            id,
            track: track.to_string(),
            title,
            description,
            prompt,
            hint,
            level,
            xp_reward,
            answers,
        });
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/// GET /quests — catalog + per-track progress for the signed-in user.
pub async fn list_quests(
    State(db): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<QuestsResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;

    let mut tracks: Vec<TrackDto> = Vec::new();
    for track in TRACKS.iter() {
        tracks.push(load_track(&db, &user_id, track).await?);
    }

    // Append user-generated quests that have no completions yet as extra quests
    // in their respective tracks.
    for track in TRACKS.iter() {
        let generated = load_generated_quests_for_track(&db, &user_id, track.name).await?;
        if let Some(track_dto) = tracks.iter_mut().find(|t| t.track_name == track.name) {
            let mut completed_ids: Vec<String> = Vec::new();
            let mut rows = db
                .query(
                    "SELECT quest_id FROM quest_completions WHERE user_id = ?1 AND track = ?2",
                    libsql::params![user_id.to_string(), track.name.to_string()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to load quest completions", e))?;
            while let Some(row) = rows
                .next()
                .await
                .map_err(|e| ApiError::internal("failed to read quest completion", e))?
            {
                if let Ok(qid) = row.get::<Option<String>>(0) {
                    if let Some(q) = qid {
                        completed_ids.push(q);
                    }
                }
            }

            for gq in generated {
                let completed = completed_ids.iter().any(|c| c == gq.id);
                track_dto.quests.push(QuestDto {
                    id: gq.id,
                    title: gq.title,
                    description: gq.description,
                    prompt: gq.prompt,
                    hint: gq.hint.unwrap_or_default(),
                    xp_reward: gq.xp_reward,
                    level: gq.level,
                    difficulty: difficulty_label(gq.level).to_string(),
                    recommended: false,
                    completed,
                });
            }

            // Recompute counts after adding generated quests
            track_dto.total_count = track_dto.quests.len();
            track_dto.completed_count = track_dto.quests.iter().filter(|q| q.completed).count();
            track_dto.mastery = track_mastery_label(track_dto.completed_count, track_dto.total_count).to_string();
        }
    }

    // Rotate completed tracks to the end and bubble active/in-progress tracks to the top.
    tracks.sort_by_key(|t| {
        let done = t.total_count > 0 && t.completed_count >= t.total_count;
        let started = t.completed_count > 0;
        (if done { 2 } else if started { 0 } else { 1 }, t.current_level)
    });

    let total_xp: i64 = tracks.iter().map(|t| t.xp).sum();
    let completed_total: usize = tracks.iter().map(|t| t.completed_count).sum();
    let quests_total: usize = tracks.iter().map(|t| t.total_count).sum();

    Ok(Json(QuestsResponse { tracks, total_xp, completed_total, quests_total }))
}

/// POST /quests/generate — generate fresh LLM questions for a track.
pub async fn generate_quests(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<GenerateRequest>,
) -> Result<Json<GenerateResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    let track = req.track.trim();
    let level = req.level.unwrap_or(1).clamp(1, 3);
    let count = req.count.unwrap_or(4).clamp(1, 20);

    // Verify track exists
    let _ = TRACKS
        .iter()
        .find(|t| t.name == track)
        .ok_or_else(|| ApiError::not_found("track not found"))?;

    // Generate via LLM
    let generated = try_generate_llm_quests(track, count, level).await;

    if generated.is_empty() {
        return Err(ApiError::internal(
            "failed to generate quests",
            "LLM unavailable or empty response",
        ));
    }

    // Persist
    save_generated_quests(&db, user_id, &generated).await?;

    Ok(Json(GenerateResponse { generated }))
}

/// POST /quest/complete — validate an answer and record the completion.
pub async fn complete_quest(
    State(db): State<DbPool>,
    headers: HeaderMap,
    Json(req): Json<CompleteRequest>,
) -> Result<Json<CompleteResponse>, ApiError> {
    let user_id = user_id_from_headers(&headers)
        .map_err(|_| ApiError::unauthorized("missing or invalid Authorization token"))?;
    validate_body(&req)?;

    // Look up quest in hardcoded catalog first, then generated quests
    let (quest_id, track_name, prompt, hint, answers, base_xp, quest_level) =
        if let Some(q) = QUESTS.iter().find(|q| q.id == req.quest_id.as_str()) {
            (
                q.id.to_string(),
                q.track.to_string(),
                q.prompt.to_string(),
                q.hint.to_string(),
                q.answers.iter().map(|s| s.to_string()).collect(),
                q.xp_reward,
                q.level,
            )
        } else {
            // Look up generated quest from DB
            let mut rows = db
                .query(
                    "SELECT title, description, prompt, hint, level, xp_reward FROM quests WHERE id = ?1 AND user_id = ?2",
                    libsql::params![req.quest_id.as_str(), user_id.to_string()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to look up generated quest", e))?;
            let Some(row) = rows.next().await.map_err(|e| ApiError::internal("failed to read generated quest", e))?
            else {
                return Err(ApiError::not_found("quest not found"));
            };
            let _title: String = row.get::<String>(0).unwrap_or_default();
            let _description: String = row.get::<String>(1).unwrap_or_default();
            let prompt_db: String = row.get::<String>(2).unwrap_or_default();
            let hint_db: Option<String> = row.get::<Option<String>>(3).ok().flatten();
            let level_db: i64 = row.get::<i64>(4).unwrap_or(1);
            let xp_db: i64 = row.get::<i64>(5).unwrap_or(10);

            // Load answers
            let mut ans_rows = db
                .query(
                    "SELECT answer_text FROM quest_answers WHERE quest_id = ?1",
                    libsql::params![req.quest_id.as_str()],
                )
                .await
                .map_err(|e| ApiError::internal("failed to load quest answers", e))?;
            let mut answers_db = Vec::new();
            while let Some(ans_row) = ans_rows
                .next()
                .await
                .map_err(|e| ApiError::internal("failed to read quest answer", e))?
            {
                if let Ok(ans) = ans_row.get::<Option<String>>(0) {
                    if let Some(a) = ans {
                        answers_db.push(a);
                    }
                }
            }

            let track_db: String = {
                let mut t_rows = db
                    .query(
                        "SELECT track FROM quests WHERE id = ?1",
                        libsql::params![req.quest_id.as_str()],
                    )
                    .await
                    .map_err(|e| ApiError::internal("failed to read quest track", e))?;
                if let Some(t_row) = t_rows.next().await.map_err(|e| ApiError::internal("failed to read quest track row", e))? {
                    t_row.get::<String>(0).unwrap_or_default()
                } else {
                    String::new()
                }
            };

            (
                req.quest_id.clone(),
                track_db,
                prompt_db,
                hint_db.unwrap_or_default(),
                answers_db,
                xp_db,
                level_db,
            )
        };

    let track = TRACKS
        .iter()
        .find(|t| t.name == track_name)
        .ok_or_else(|| ApiError::internal("quest catalog is broken", "missing track"))?;

    let before = load_track(&db, &user_id, track).await?;
    if before.quests.iter().any(|q| q.id == req.quest_id.as_str() && q.completed) {
        return Ok(Json(CompleteResponse {
            correct: true,
            already_completed: true,
            xp_gained: 0,
            level_up: false,
            message: "You already completed this quest.".to_string(),
            hint: None,
            track: before,
        }));
    }

    // Grade the answer — try exact match first, then LLM
    let normalized = normalize_answer(&req.answer);
    let exact_correct = answers.iter().any(|a| normalize_answer(a) == normalized);

    let grade = if exact_correct {
        GradeResult {
            correct: true,
            feedback: "Correct!".to_string(),
            confidence: 1.0,
        }
    } else {
        grade_answer(
            &GeneratedQuest {
                id: quest_id.clone(),
                track: track_name.clone(),
                title: String::new(),
                description: String::new(),
                prompt,
                hint: Some(hint.clone()),
                level: quest_level,
                xp_reward: base_xp,
                answers,
            },
            &req.answer,
        )
        .await
    };

    if !grade.correct {
        return Ok(Json(CompleteResponse {
            correct: false,
            already_completed: false,
            xp_gained: 0,
            level_up: false,
            message: grade.feedback,
            hint: Some(hint),
            track: before,
        }));
    }

    let award = scaled_xp_reward(base_xp, quest_level, before.current_level);
    let id = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO quest_completions (id, user_id, quest_id, track, xp) VALUES (?1, ?2, ?3, ?4, ?5)",
        libsql::params![
            id,
            user_id.clone(),
            req.quest_id.as_str(),
            track_name,
            award
        ],
    )
    .await
    .map_err(|e| ApiError::internal("failed to record quest completion", e))?;

    let after = load_track(&db, &user_id, track).await?;
    sync_quest_track(&db, &user_id, track.name, after.current_level, after.xp).await?;
    let _ = crate::streak::award_xp(&db, &user_id, award as i32).await;

    let level_up = after.current_level > before.current_level;
    let message = if level_up {
        format!(
            "Correct! +{} XP — {} reached level {}!",
            award, track.title, after.current_level
        )
    } else {
        format!("Correct! +{} XP", award)
    };

    Ok(Json(CompleteResponse {
        correct: true,
        already_completed: false,
        xp_gained: award,
        level_up,
        message,
        hint: None,
        track: after,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn difficulty_mastery_and_scaling_work() {
        assert_eq!(difficulty_label(1), "Beginner");
        assert_eq!(difficulty_label(2), "Intermediate");
        assert_eq!(difficulty_label(3), "Advanced");
        assert_eq!(track_mastery_label(0, 4), "Unstarted");
        assert_eq!(track_mastery_label(1, 4), "Warming up");
        assert_eq!(track_mastery_label(2, 4), "Proficient");
        assert_eq!(track_mastery_label(4, 4), "Mastered");
        assert_eq!(scaled_xp_reward(10, 1, 1), 10);
        assert_eq!(scaled_xp_reward(15, 2, 1), 20);
        assert_eq!(scaled_xp_reward(15, 2, 2), 18);
    }

    #[test]
    fn normalize_answer_handles_quotes_and_spacing() {
        assert_eq!(normalize_answer("  `GIT   Status`; "), "git status");
    }
}

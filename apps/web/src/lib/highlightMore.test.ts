import { describe, expect, it } from "bun:test";
import { canHighlight, languageForFence, linesFromRuns, MORE_LANGUAGES, type SyntaxRole } from "./highlight.ts";
import { highlightMoreRuns } from "./highlightMore.ts";
import { highlightKnown, highlightOffThread } from "./highlightOffThread.ts";

type Language = keyof typeof MORE_LANGUAGES;

/** Each text ends in a line that a quote or a comment read wrongly before it would take in; `roles` are its tokens. */
const SAMPLES: Record<Language, { code: string; roles: Record<string, SyntaxRole> }> = {
  csharp: { code: String.raw`#region it's
var c = '"'; var v = @"c:\dir\"; var i = $"a {x["k"]} b"; var r = """raw "q" // no"""; // it's
public record P(int X); // end`, roles: { public: "keyword", record: "keyword", int: "type", "// end": "comment" } },
  dart: { code: String.raw`var s = 'a ${"$"}{b['in']} c'; var r = r'raw\'; /* it's */
late final int? y; // end`, roles: { late: "keyword", final: "keyword", int: "type", "// end": "comment" } },
  elixir: { code: String.raw`x = ~r/ab"c/; y = ~s(it's "q"); c = ?"; "a #{b["in"]} c" # it's
def a?(b), do: nil # end`, roles: { def: "keyword", nil: "keyword", "# end": "comment" } },
  fsharp: { code: String.raw`let c = '"' (* it's *)
let f (x: 'a) = @"c:\" + """raw "q" // no""" // end`, roles: { let: "keyword", '@"c:\\"': "string", '"""raw "q" // no"""': "string", "// end": "comment" } },
  graphql: { code: `"""doc "q" it's # no"""
type A { b(c: Int = 1): String } # end`, roles: { type: "keyword", "1": "number", "# end": "comment" } },
  groovy: { code: `// it's
def g = "a ${"$"}{b} c" + 'it"s'
return true // end`, roles: { "'it\"s'": "string", return: "keyword", true: "keyword", "// end": "comment" } },
  haskell: { code: String.raw`{- a {- nested -} it's -}
f x' = x' ++ ['"', '\'']
data P = P deriving Show -- end`, roles: { data: "keyword", deriving: "keyword", "-- end": "comment" } },
  ini: { code: `; it's "a
[sec]
it = it's fine
key = 5 ; it's`, roles: { "; it's \"a": "comment", "[sec]": "meta", key: "variable", "5": "number", "; it's": "comment" } },
  java: { code: String.raw`char c = '"'; String t = """
  text "quoted" // no
  """; // it's
public final int x = 1; // end`, roles: { public: "keyword", int: "type", "1": "number", "// end": "comment" } },
  julia: { code: `c = '"'; t = A' * B'; m = """multi "q" # no""" #= it's =#
function f() end # end`, roles: { function: "keyword", f: "function", "# end": "comment" } },
  kotlin: { code: `val c = '"'; val r = """raw "q" // no"""; val s = "a ${"$"}{b.map { "in" }} c" // it's
fun f(): Int = 1 // end`, roles: { fun: "keyword", f: "function", Int: "type", "// end": "comment" } },
  less: { code: `// it's "a
.b { color: @a; } // end`, roles: { "// it's \"a": "comment", ".b": "type", color: "variable", "// end": "comment" } },
  lua: { code: `local s = [[long "q" -- no]] --[[ block
it's ]]
local x = nil -- end`, roles: { local: "keyword", nil: "keyword", "-- end": "comment" } },
  makefile: { code: `# it's
all: a
	@echo "don't" && echo it's $@
ifeq (a,b) # end`, roles: { all: "function", "$@": "variable", ifeq: "keyword", "# end": "comment" } },
  objectivec: { code: String.raw`#pragma mark - it's
char c = '"'; NSString *s = @"it's"; /* it's */
@interface A @end // end`, roles: { "@interface": "keyword", "// end": "comment" } },
  perl: { code: `my $r = $x =~ m/ab"c#d/; $y =~ s/'/"/g; my $h = q{it's};
print <<"EOT";
heredoc "it's # no
EOT
return 1; # end`, roles: { return: "keyword", "1": "number", "# end": "comment" } },
  powershell: { code: `$s = "a $($b["in"]) \`" d"; $h = @"
here "q" # no
"@ <# it's #>
if ($x) { Get-Item 1 } # end`, roles: { if: "keyword", "Get-Item": "function", "1": "number", "# end": "comment" } },
  properties: { code: `# it's "a
a.b=it's "q
# end`, roles: { "a.b": "variable", "it's \"q": "string", "# end": "comment" } },
  protobuf: { code: `// it's "a
message A { repeated string b = 1; } // end`, roles: { "message": "keyword", string: "type", "1": "number", "// end": "comment" } },
  r: { code: `#' it's
x <- c("it's", 'q"q')
f <- function(a) TRUE # end`, roles: { function: "keyword", TRUE: "keyword", "# end": "comment" } },
  ruby: { code: `r = /ab"c#d/i; q = %q(it's); s = "a #{b["in"]} c" # it's
t = <<~EOS
  heredoc "it's # no
EOS
def a? = x / 2 # end`, roles: { def: "keyword", "2": "number", "# end": "comment" } },
  rust: { code: String.raw`let c = '"'; let r = r#"raw "q" // no"#; 'outer: loop { /* a /* nested */ it's */ }
fn a<'a>(x: &'a str) { println!("it's"); } // end`, roles: { fn: "keyword", str: "type", '"it\'s"': "string", "// end": "comment" } },
  scala: { code: String.raw`val c = '"'; val d = '\''; val m = """raw "q" // no"""; /* a /* nested */ it's */
case class A(x: Int) // end`, roles: { "case": "keyword", "class": "keyword", "// end": "comment" } },
  scss: { code: `// it's "a
.b { color: $a; @include c("x"); } // end`, roles: { "// it's \"a": "comment", ".b": "type", $a: "variable", "@include": "meta", "// end": "comment" } },
  swift: { code: String.raw`let s = "a \(b("in")) c"; let r = #"raw "q" // no"# // it's
func f() -> Int { nil } // end`, roles: { func: "keyword", f: "function", Int: "type", "// end": "comment" } },
};

const tokens = (code: string, language: string) => linesFromRuns(code, highlightMoreRuns(code, language));

describe("highlightMoreRuns", () => {
  it.each(Object.entries(SAMPLES))("colours %s, its last line too", (language, { code, roles }) => {
    const lines = tokens(code, language);
    expect(lines.map((line) => line.map((token) => token.text).join("")).join("\n")).toBe(code);
    const last = [...lines.at(-1)!, ...lines.flat()];
    expect(Object.fromEntries(Object.keys(roles).map((text) => [text, last.find((token) => token.text === text)?.role ?? null]))).toEqual(roles);
  });
  it("knows every language by its own name and by each of its words", () => {
    for (const [language, words] of Object.entries(MORE_LANGUAGES)) {
      expect(canHighlight(language)).toBe(true);
      for (const word of [language, ...words]) expect(languageForFence(word)).toBe(language);
    }
  });
});

describe("the worker of these languages", () => {
  it("colours a short text too, which the page itself never does", async () => {
    const code = "fn main() {} // short";
    expect(highlightKnown(code, "rust")).toBeNull();
    expect(await highlightOffThread(code, "rust").promise).toEqual(tokens(code, "rust"));
    expect(highlightKnown(code, "rust")?.lines).toEqual(tokens(code, "rust"));
  });
});

// The build hands a regular expression the browser may not parse to `RegExp`, which throws there (#2534).
it("knows none of them on a browser that cannot look behind, and keeps the near grammars", () => {
  const script = `
    globalThis.RegExp = new Proxy(RegExp, { construct(target, args, self) {
      if (/\\(\\?<[=!]/.test(String(args[0]))) throw new SyntaxError("invalid group specifier name");
      return Reflect.construct(target, args, self);
    } });
    const { canHighlight, languageForPath } = await import(${JSON.stringify(new URL("./highlight.ts", import.meta.url).href)});
    console.log(JSON.stringify([canHighlight("rust"), ...["a.rs", "Makefile", "a.scss", "a.ini", "a.ts"].map(languageForPath)]));`;
  const run = Bun.spawnSync([process.execPath, "-e", script]);
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual([false, null, null, "css", "toml", "ts"]);
});

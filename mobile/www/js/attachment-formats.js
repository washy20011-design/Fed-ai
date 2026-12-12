// Offline parsers share this catalogue. Extensions identify a parser, not trusted file contents.
export const TEXT_EXTENSIONS = Object.freeze(('txt md mdx rst adoc tex org nfo log csv tsv json jsonl ndjson yaml yml toml xml plist ini cfg conf env properties sql graphql gql proto html htm xhtml css scss sass less styl js jsx mjs cjs ts tsx mts cts vue svelte astro py pyw pyx ipynb java kt kts scala groovy gradle c h cpp hpp cc cxx cs fs fsx vb go rs swift m mm dart rb erb php phtml pl pm lua r rmd jl ex exs erl hrl clj cljs cljc edn hs lhs ml mli elm nim zig v sol move cairo sh bash zsh fish ps1 psm1 bat cmd dockerfile mk cmake tf hcl nginx htaccess gitignore gitattributes editorconfig srt vtt ass sub svg fb2 s cssm coffee litcoffee clojure pas pp d prg awk sed bashrc zshrc gitmodules npmrc lock').split(' '));
export const ARCHIVE_EXTENSION = /\.(zip|jar|apk|epub)$/i;
export const DOCUMENT_EXTENSION = /\.(pdf|docx|doc|odt|rtf|xlsx|xls|ods|wasm)$/i;
export const BINARY_EXTENSION = /\.(so|dex|class|dll|exe|o|a|lib|png|jpe?g|webp|gif|bmp|ico|pdf|woff2?|ttf|otf|mp[34]|wav|ogg|flac|zip|jar|apk|epub|docx?|xlsx?|ods|odt|wasm|bin|dat|db|sqlite3?)$/i;
export function extension(name) { const match = String(name).toLowerCase().match(/\.([^.\/]+)$/); return match?.[1] || ''; }
export function knownTextFile(name, type = '') {
  return type.startsWith('text/') || TEXT_EXTENSIONS.includes(extension(name)) || /^(application\/(json|xml|javascript|x-yaml|toml))$/i.test(type)
    || /(^|\/)(Dockerfile|Makefile|LICENSE|COPYING|NOTICE|README|Procfile|Gemfile|Rakefile|CMakeLists\.txt|\.[\w.-]+)$/i.test(name);
}

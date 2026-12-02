/**
 * The page `tentacle config docs providers` prints before the key's own docs
 * (docs/feat/model-providers-s3b.md D2/D3). Plain text, no I/O. Local servers
 * and cloud providers are equals: no one is "the default".
 */
export const PROVIDERS_PAGE = `Model providers

A provider is one server that answers model requests: its address, its key and
(optionally) the models you give short names to. Local servers and cloud
providers are the same kind of thing:

  Ollama      http://127.0.0.1:11434/v1
  llama.cpp   http://127.0.0.1:8080/v1
  LM Studio   http://127.0.0.1:1234/v1
  vLLM        http://127.0.0.1:8000/v1
  SGLang      http://127.0.0.1:30000/v1
  OpenAI      https://api.openai.com/v1
  Anthropic   "provider": "anthropic" (its own Messages API)

First start
  With no config file, tentacle writes a short one and asks 127.0.0.1 on the
  ports above (11434, 8080, 1234, 8000, 30000), all at once, for /v1/models: no
  key, no redirect, 300 ms each. The first one in that order with a valid list
  becomes "home" (none: 11434).
  The main model is "sonnet" when ANTHROPIC_API_KEY is set and not empty, else
  "home". Run \`tentacle --profile local\` to use "home" with a key set.

Keys
  "apiKey": "\${NAME}" reads the environment variable NAME at start, in memory
  only: the file never holds the secret. A provider you use whose variable is
  missing stops the start with one line naming the variable. "apiKeyCommand"
  runs a command instead, once, and uses what it prints. A key goes only to its
  own provider's server.

A provider name as a model
  "model": "home" (or "--model home") names a provider, not a model: tentacle
  asks that server for its models when it starts and uses the one it names (a
  local server with several: the one that is loaded, else the first). A model
  you gave a short name keeps its own limits; any other uses the provider's.
  If the server does not answer, the screen starts and says so, and each message
  asks again; "-p" and "run" stop with one line. "titleModel" and the sub-agent
  settings still need a short name (an alias).
  TENTACLE_PROVIDER or TENTACLE_MODEL_BASE_URL change the server, so with a
  provider name they need TENTACLE_MODEL too: a key never goes to a server just
  to ask it a question.

The queue
  A local server (this computer or its private network) gets one request at a
  time from one tentacle process: the next waits its turn, and the titles that
  name sessions go last and give way to your messages. A fast local server, a
  LAN server or a local proxy to a cloud service is slowed to the same one at a
  time. Two tentacle processes are not queued together.
`;

# Security

Please report a vulnerability privately, through "Report a vulnerability" on this repository's Security tab, not in a
public issue.

What RigTune does and does not protect:

- The engine listens on 127.0.0.1 only, and websites from other origins are refused. There is no password: every
  program on the same PC can use the API while it runs. Do not put it behind a public proxy.
- The downloaded engine is one fixed llama.cpp build, checked against a SHA-256 stored in this repository.
- Prompts and replies stay on the PC. The only network request RigTune makes is that engine download. When `compare`
  starts Ollama, Ollama may make requests of its own.
- Model files are read by llama.cpp. Use files from sources you trust.

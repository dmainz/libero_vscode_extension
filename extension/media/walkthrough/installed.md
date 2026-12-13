# What was installed

Installing Libero also installed two other extensions. They give you HDL editing:

| Extension                                       | For                     | Needs a download?                                   |
| ----------------------------------------------- | ----------------------- | --------------------------------------------------- |
| **slang** (`hudson-river-trading.vscode-slang`) | Verilog / SystemVerilog | **Yes:** its server, slang-server, comes separately |
| **VHDL-LS** (`hbohlin.vhdl-ls`)                 | VHDL                    | No, its server is included                          |

## Expect a prompt from slang

The first time you open a folder with Verilog files, **the slang extension asks to download
slang-server**. That prompt comes from slang, not from Libero. Choose **Install**:

- It downloads about 5 MB from slang-server's GitHub releases (13 MB once unpacked) into VS Code's storage for the slang extension.
- It can take from a few seconds to several minutes, depending on your connection to GitHub.
- It is asked once. After that, slang-server starts by itself.

## What works without it

| Feature                                             | Without slang-server | With slang-server |
| --------------------------------------------------- | -------------------- | ----------------- |
| Libero project view, build, programming             | Yes                  | Yes               |
| Instantiation completion (`CLKINT`, components)     | Yes                  | Yes               |
| Verilog errors (wrong port names, unknown modules)  | No                   | Yes               |
| Hover and go-to-definition on macros and components | No                   | Yes               |

If you dismiss the prompt, Libero reminds you about 20 seconds after start-up and offers the
install again. You can also come back to this page with **Libero: Get Started**.

Installation
============

Prerequisites
-------------

GOD currently expects:

- macOS/Linux: Python 3.11 or newer, Node.js and ``npm``, ``uv``, and ``screen``.
- Windows: PowerShell 5.1+ and ``winget``. The PowerShell entrypoint auto-installs missing Git, Node.js LTS/npm, and ``uv``; ``uv`` supplies the managed Python runtime.

On macOS:

.. code-block:: bash

   brew install python node uv screen

Clone
-----

.. code-block:: bash

   git clone --depth 1 https://github.com/XiaoLuoLYG/GOD.git
   cd GOD

The repository includes AgentSociety. The launcher downloads JiuwenSwarm only when a selected experiment needs it.

Install by starting
-------------------

The recommended install path is the same as the start path:

.. code-block:: bash

   ./scripts/god.sh start

On Windows PowerShell, use:

.. code-block:: powershell

   .\scripts\god.cmd start

On first run, the script creates ``.env`` from ``.env.example``, installs the backend and frontend, and opens the setup wizard.

The first JiuwenSwarm experiment downloads a pinned archive, checks its SHA-256 digest and
installs dependencies under ``.god/jiuwen-*``. Set ``RUNTIME_ROOT`` before startup to reuse a compatible checkout.
Experiments using only OpenAI-compatible or Codex residents skip this download.

Install only
------------

Setup installs the control room and any runtime required by the selected experiment. With no selection, only the control room and its backend are installed.

.. code-block:: bash

   ./scripts/god.sh setup

If you already know the dependencies are ready and want to skip setup checks during startup:

.. code-block:: bash

   GOD_SKIP_SETUP=1 ./scripts/god.sh start

Optional research dependencies
------------------------------

The launcher installs the control room without notebooks, documentation tools, model training or
statistical report packages. Both built-in experiments run with the default installation.

Run the command you need from ``agentsociety/`` in any shell. The first adds report generation
and plotting. The second adds PyTorch and the other packages for training and loading feed
recommenders. Rule-based feeds work without either extra.

.. code-block:: bash

   uv sync --locked --no-dev --inexact --package agentsociety2 --extra analysis
   uv sync --locked --no-dev --inexact --package agentsociety2 --extra recommendation

These commands preserve existing extras. An exact sync without the matching extras can remove
them. Use ``uv run --locked pytest -q packages/agentsociety2/tests`` for development tests.

Local-only files
----------------

Do not commit local runtime state:

- ``.env``
- ``.god/``
- ``.live/``
- ``agentsociety/quick_experiments/**/run*/``
- generated ``Generated_Agent_*.png`` sprite files
- generated map packages under ``agentsociety/custom/generated_maps/``

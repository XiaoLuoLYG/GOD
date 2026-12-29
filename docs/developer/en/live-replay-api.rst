Live and Replay API
===================

GOD's browser UI uses a small set of backend API families.

Live experiment control
-----------------------

Base prefix:

.. code-block:: text

   /api/v1/live-experiments/{hypothesis_id}/{experiment_id}

Important actions:

.. list-table::
   :header-rows: 1

   * - Method
     - Path
     - Purpose
   * - ``POST``
     - ``/sessions``
     - Start or attach a live experiment.
   * - ``GET``
     - ``/status``
     - Read live status.
   * - ``POST``
     - ``/run-step``
     - Advance one step.
   * - ``POST``
     - ``/intervene``
     - Request an environment action or deliver an instruction.
   * - ``POST``
     - ``/ask``
     - Ask one target, a group, or the whole town.
   * - ``POST``
     - ``/auto``
     - Toggle auto-run.
   * - ``POST``
     - ``/pause``
     - Pause auto-run.
   * - ``POST``
     - ``/stop``
     - Stop live execution.

Live intervention modes
~~~~~~~~~~~~~~~~~~~~~~~

Pass the workspace root in the ``workspace_path`` query parameter. With the session
waiting, send this JSON body to ``POST /intervene`` to queue a request for agent 1.

.. code-block:: json

   {
     "instruction": "Move to library.",
     "target": {"type": "agent", "agent_id": 1},
     "execution_mode": "agent_mediated"
   }

Before sending the request, check that ``InterveneRequest`` in ``/openapi.json``
lists ``execution_mode``.
Older servers can silently ignore the field and start movement immediately.

- ``agent_mediated`` requires every selected agent to support ``queue_intervention``.
  The agent receives the full instruction in its queue for the next step.
- ``direct_environment`` requires a recognized movement instruction and an
  environment with ``move_agent``. It calls the environment directly for each
  selected agent, including residents with a session.
- ``auto`` (default) keeps the existing routing. One command can move some
  agents directly and queue instructions for others. The ``society`` target
  supports only ``auto``. Use ``all_agents`` to select everyone explicitly.

A completed command includes ``target.requested_mode`` and ``target.receipts``.
Each receipt identifies the actual ``execution_mode``, ``operation``, ``outcome``
and, where applicable, ``agent_id``. Movement reports ``accepted``, ``rejected``
or ``unknown`` based on the environment response. A queue reports ``queued``.
Other calls report ``returned``, including delegation to ``society``.
Check later replay frames for actions or arrival. A receipt alone cannot
establish that an agent chose to follow an instruction.

SQLite stores the same target in ``core_operator_command.target_json``.
Markdown artifacts and exported ``commands.json`` retain it as ``target``.
Treat missing receipts in older recordings as unknown.

Replay data
-----------

Base prefix:

.. code-block:: text

   /api/v1/replay/{hypothesis_id}/{experiment_id}

Common reads:

- ``/info``
- ``/datasets``
- ``/map``
- ``/map/tiled``
- ``/map/assets/{tileset_index}``
- ``/map/preview``
- ``/map/characters/{character_name}``
- ``/map/location-assets/{location_id}``
- ``/timeline``

Setup and configuration
-----------------------

- ``/api/v1/god/setup/*`` owns setup wizard model config, draft generation, Agent Studio generation, publish, and start-request flow.
- ``/api/v1/experiment-configs/*`` owns experiment config read/write and agent import/apply flows.
- ``/api/v1/god/map-studio/*`` owns map draft generation, upload, validation, and publish.

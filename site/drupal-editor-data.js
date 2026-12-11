window.drupalEditorReplay = {
  "mode": "recorded",
  "baseline": {
    "commit": "72f42f899d27132b6f3e8d102366ca66cddefcee",
    "artifact": "main.rl",
    "rawSha256": "ccfe7f5259669cb0b59376c4a32918f2dd89e7a77538978dc64d6b333650832e"
  },
  "diff": {
    "path": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php",
    "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter",
    "line": 158,
    "patch": "diff --git a/examples/canvas-ci/canvas/src/Hook/ReduxIntegratedFieldWidgetsHooks.php b/examples/canvas-ci/canvas/src/Hook/ReduxIntegratedFieldWidgetsHooks.php\nindex 460fbaf..2017aa8 100644\n--- a/examples/canvas-ci/canvas/src/Hook/ReduxIntegratedFieldWidgetsHooks.php\n+++ b/examples/canvas-ci/canvas/src/Hook/ReduxIntegratedFieldWidgetsHooks.php\n@@ -149,13 +149,3 @@ class ReduxIntegratedFieldWidgetsHooks implements TrustedCallbackInterface {\n   public function fieldWidgetSingleElementLinkDefaultWidgetFormAlter(array &$form, FormStateInterface $form_state, array $context): void {\n-    if ($this->themeManager->getActiveTheme()->getName() === 'canvas_stark') {\n-      // We want the link widget to have less information, so we need to revert\n-      // the description mangling happening at\n-      // \\Drupal\\link\\Plugin\\Field\\FieldWidget\\LinkWidget::formElement.\n-      if (!empty($form['#description'])) {\n-        $form['uri']['#description'] = $form['#description'];\n-      }\n-      else {\n-        unset($form['uri']['#description']);\n-      }\n-    }\n+    // Before #3492366 the link widget used its default help.\n   }\n"
  },
  "query": "MATCH (test:RuntimeTest {base:$base})-[:OBSERVED_METHOD]->(:RuntimeMethod {base:$base})\n  <-[:CHANGES_METHOD]-(change:ChangedMethod {base:$base})\nRETURN DISTINCT test.id AS id, test.path AS spec, change.path AS file, change.name AS method\nORDER BY id, file, method\n",
  "parameters": {
    "base": "72f42f899d27132b6f3e8d102366ca66cddefcee"
  },
  "rows": [
    {
      "id": "0e2d9f84ecfddcc756ac-06d6bc5e1417ab834f0a",
      "spec": "tests/src/Playwright/componentOperations.spec.ts",
      "file": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php",
      "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter"
    },
    {
      "id": "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa",
      "spec": "tests/src/Playwright/componentOperations.spec.ts",
      "file": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php",
      "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter"
    },
    {
      "id": "0e2d9f84ecfddcc756ac-3918fc99e3b87869f968",
      "spec": "tests/src/Playwright/componentOperations.spec.ts",
      "file": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php",
      "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter"
    },
    {
      "id": "0e2d9f84ecfddcc756ac-3e67f701247e662c98a1",
      "spec": "tests/src/Playwright/componentOperations.spec.ts",
      "file": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php",
      "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter"
    },
    {
      "id": "0e2d9f84ecfddcc756ac-d6b8f6887f04eb6075c1",
      "spec": "tests/src/Playwright/componentOperations.spec.ts",
      "file": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php",
      "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter"
    }
  ],
  "cases": [
    {
      "id": "0e2d9f84ecfddcc756ac-174bcf1c8d2ac27ca1d6",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 52,
        "titlePath": [
          "Layer and Components Panel"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-d6b8f6887f04eb6075c1",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 94,
        "titlePath": [
          "Component hovers and clicks"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 166,
        "titlePath": [
          "Shows prop descriptions, but omits link field help"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-3e67f701247e662c98a1",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 196,
        "titlePath": [
          "Can handle empty heading prop in hero component"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-59d2fa4baaf130974ef7",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 251,
        "titlePath": [
          "Can delete component with delete key"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-93cfaffe0341e13f0bb9",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 264,
        "titlePath": [
          "Can add a component with slots"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-3918fc99e3b87869f968",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 322,
        "titlePath": [
          "The iframe loads the SDC CSS"
        ]
      }
    },
    {
      "id": "0e2d9f84ecfddcc756ac-06d6bc5e1417ab834f0a",
      "path": "tests/src/Playwright/componentOperations.spec.ts",
      "selector": {
        "file": "componentOperations.spec.ts",
        "line": 347,
        "titlePath": [
          "Should be able to blur autocomplete without problems. See #3519734"
        ]
      }
    }
  ],
  "selectedIds": [
    "0e2d9f84ecfddcc756ac-06d6bc5e1417ab834f0a",
    "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa",
    "0e2d9f84ecfddcc756ac-3918fc99e3b87869f968",
    "0e2d9f84ecfddcc756ac-3e67f701247e662c98a1",
    "0e2d9f84ecfddcc756ac-d6b8f6887f04eb6075c1"
  ],
  "skippedIds": [
    "0e2d9f84ecfddcc756ac-174bcf1c8d2ac27ca1d6",
    "0e2d9f84ecfddcc756ac-59d2fa4baaf130974ef7",
    "0e2d9f84ecfddcc756ac-93cfaffe0341e13f0bb9"
  ],
  "failedIds": [
    "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa"
  ],
  "graph": {
    "query": "MATCH p = (t:RuntimeTest {id:$case,base:$base})-[:PRODUCED_COVERAGE]->(q:CoverageRequest)\n  -[:OBSERVED_LINES]->(m:RuntimeMethod {base:$base,name:$method})<-[:CHANGES_METHOD]-(:ChangedMethod {base:$base})\nWHERE $line IN q.lines RETURN p",
    "parameters": {
      "base": "72f42f899d27132b6f3e8d102366ca66cddefcee",
      "case": "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa",
      "method": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter",
      "line": 158
    },
    "nodes": [
      {
        "id": 23,
        "label": "RuntimeTest",
        "properties": {
          "base": "72f42f899d27132b6f3e8d102366ca66cddefcee",
          "id": "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa",
          "line": 166,
          "path": "tests/src/Playwright/componentOperations.spec.ts",
          "title": "Shows prop descriptions, but omits link field help"
        }
      },
      {
        "id": 26,
        "label": "CoverageRequest",
        "properties": {
          "httpMethod": "PATCH",
          "lines": [
            309,
            31,
            37,
            150,
            154,
            161,
            158
          ],
          "path": "/canvas/api/v0/form/component-instance/canvas_page/3",
          "status": 200
        }
      },
      {
        "id": 3,
        "label": "RuntimeMethod",
        "properties": {
          "base": "72f42f899d27132b6f3e8d102366ca66cddefcee",
          "name": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter",
          "path": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php"
        }
      },
      {
        "id": 68,
        "label": "ChangedMethod",
        "properties": {
          "base": "72f42f899d27132b6f3e8d102366ca66cddefcee",
          "name": "Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks::fieldWidgetSingleElementLinkDefaultWidgetFormAlter",
          "path": "src/Hook/ReduxIntegratedFieldWidgetsHooks.php"
        }
      }
    ],
    "edges": [
      {
        "id": 59,
        "from": 23,
        "to": 26,
        "type": "PRODUCED_COVERAGE"
      },
      {
        "id": 61,
        "from": 26,
        "to": 3,
        "type": "OBSERVED_LINES"
      },
      {
        "id": 219,
        "from": 68,
        "to": 3,
        "type": "CHANGES_METHOD"
      }
    ]
  },
  "request": {
    "httpMethod": "PATCH",
    "lines": [
      309,
      31,
      37,
      150,
      154,
      161,
      158
    ],
    "path": "/canvas/api/v0/form/component-instance/canvas_page/3",
    "status": 200
  },
  "comparison": {
    "runs": {
      "selected": {
        "durationMs": 36113.810000000005,
        "statuses": {
          "0e2d9f84ecfddcc756ac-d6b8f6887f04eb6075c1": "passed",
          "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa": "failed",
          "0e2d9f84ecfddcc756ac-3e67f701247e662c98a1": "passed",
          "0e2d9f84ecfddcc756ac-3918fc99e3b87869f968": "passed",
          "0e2d9f84ecfddcc756ac-06d6bc5e1417ab834f0a": "passed"
        }
      },
      "full": {
        "durationMs": 40785.071,
        "statuses": {
          "0e2d9f84ecfddcc756ac-174bcf1c8d2ac27ca1d6": "passed",
          "0e2d9f84ecfddcc756ac-d6b8f6887f04eb6075c1": "passed",
          "0e2d9f84ecfddcc756ac-354fce091ff8df7b85fa": "failed",
          "0e2d9f84ecfddcc756ac-3e67f701247e662c98a1": "passed",
          "0e2d9f84ecfddcc756ac-59d2fa4baaf130974ef7": "passed",
          "0e2d9f84ecfddcc756ac-93cfaffe0341e13f0bb9": "passed",
          "0e2d9f84ecfddcc756ac-3918fc99e3b87869f968": "passed",
          "0e2d9f84ecfddcc756ac-06d6bc5e1417ab834f0a": "passed"
        }
      }
    },
    "merge": "5e92df9102f17ab400e8668c62517b63af3b7f32"
  },
  "receipt": {
    "nativeQueryRan": true,
    "immutableBaselineUnchanged": true,
    "recapture": false,
    "rawSha256": "ccfe7f5259669cb0b59376c4a32918f2dd89e7a77538978dc64d6b333650832e"
  }
};
window.drupalEditorCaptions = "WEBVTT\n\n00:00:00.250 --> 00:00:04.071\nCI spends runner time on tests\nthat never reach the change.\n\n00:00:04.390 --> 00:00:08.276\nHere I’m adding a hero component\nto a page in Drupal Canvas.\n\n00:00:08.820 --> 00:00:12.409\nDrupal’s generic link help\nis supposed to stay out of this form.\n\n00:00:13.230 --> 00:00:16.662\nThis Playwright test opens the editor\nand checks the link field.\n\n00:00:17.160 --> 00:00:20.554\nOn main, CoRelate records\nwhat each test reaches.\n\n00:00:21.100 --> 00:00:24.265\nWe store the tests, requests,\nand methods they reached\n\n00:00:24.265 --> 00:00:26.820\nin one portable RelateDB file.\n\n00:00:27.270 --> 00:00:30.420\nThis is the coverage archive\nfor one exact revision.\n\n00:00:30.780 --> 00:00:34.277\nA later pull request with the same base\ncan reuse the archive.\n\n00:00:34.630 --> 00:00:38.188\nI rolled back the link-field customization\nin a disposable copy.\n\n00:00:38.590 --> 00:00:40.904\nThe diff points to one changed method.\n\n00:00:41.470 --> 00:00:43.749\nNow we can ask which tests reached it.\n\n00:00:44.180 --> 00:00:46.954\nFollow both relationships\ninto the same method.\n\n00:00:47.370 --> 00:00:49.817\nThe pull request job restores main’s archive\n\n00:00:49.817 --> 00:00:51.974\nand applies the diff to a working copy.\n\n00:00:52.320 --> 00:00:53.481\nI’ll run the Cypher now.\n\n00:00:53.950 --> 00:00:56.307\nRelateDB recommends five of the eight tests,\n\n00:00:56.307 --> 00:00:58.617\nincluding the one from the editor.\n\n00:00:59.180 --> 00:01:01.185\nIt reuses the saved coverage.\n\n00:01:01.910 --> 00:01:03.897\nMain’s archive stays unchanged.\n\n00:01:04.930 --> 00:01:07.763\nThe graph gives developers\na test recommendation\n\n00:01:07.763 --> 00:01:10.079\nthey can replay and explain\non the pull request.\n\n00:01:10.960 --> 00:01:13.054\nBoth runs caught the same regression.\n\n00:01:14.550 --> 00:01:16.491\nThe generic link help appeared again.\n\n00:01:18.870 --> 00:01:22.916\nIf saved evidence is missing,\nCI runs all eight tests.\n";

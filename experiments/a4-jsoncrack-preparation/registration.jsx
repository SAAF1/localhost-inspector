import { createContext, useContext, useLayoutEffect, useMemo, useState } from "react";
import { Box, MantineProvider, createTheme } from "@mantine/core";
import { StyleSheetManager, ThemeProvider } from "styled-components";
import { JSONCrack } from "jsoncrack-react";
import GlobalStyle from "../../src/constants/globalStyle";
import { darkTheme, lightTheme } from "../../src/constants/theme";
import example from "../../src/data/example.json";
import { BottomBar } from "../../src/features/editor/BottomBar";
import { ThemeToggle } from "../../src/features/editor/Toolbar/ThemeToggle";
import { GraphView } from "../../src/features/editor/views/GraphView";
import { TreeView } from "../../src/features/editor/views/TreeView";
import useConfig from "../../src/store/useConfig";
import useJson from "../../src/store/useJson";

const FrameContext = createContext(null);
const exampleText = JSON.stringify(example, null, 2);

function RegionRoot({ children, theme, styleUrls }) {
  const [frame, setFrame] = useState(null);
  const dark = useConfig(state => state.darkmodeEnabled);
  const toggleDarkMode = useConfig(state => state.toggleDarkMode);
  const effectiveTheme = dark ? "dark" : "light";

  useLayoutEffect(() => {
    toggleDarkMode(theme === "dark");
    useJson.getState().setJson(exampleText);
  }, [theme, toggleDarkMode]);

  useLayoutEffect(() => {
    if (!frame) return;
    const html = frame.documentElement;
    const originalScheme = html.getAttribute("data-mantine-color-scheme");
    const links = styleUrls.map(href => Object.assign(frame.createElement("link"), { rel: "stylesheet", href }));
    frame.head.append(...links);
    return () => {
      links.forEach(link => link.remove());
      if (originalScheme === null) html.removeAttribute("data-mantine-color-scheme");
      else html.setAttribute("data-mantine-color-scheme", originalScheme);
    };
  }, [frame, styleUrls]);

  const mantineTheme = useMemo(() => {
    if (!frame) return undefined;
    const portal = { defaultProps: { portalProps: { target: frame.body } } };
    return createTheme({ components: { Menu: portal, Tooltip: portal, Popover: portal } });
  }, [frame]);

  return (
    <main ref={element => { if (element) setFrame(element.ownerDocument); }}
      aria-label="JSON Crack design region" data-region-theme={effectiveTheme}
      style={{ minHeight: "100vh", background: dark ? darkTheme.GRID_BG_COLOR : lightTheme.GRID_BG_COLOR }}>
      {frame && mantineTheme && (
        <StyleSheetManager target={frame.head}>
          <MantineProvider forceColorScheme={effectiveTheme} getRootElement={() => frame.documentElement} theme={mantineTheme}>
            <ThemeProvider theme={dark ? darkTheme : lightTheme}>
              <GlobalStyle />
              <FrameContext.Provider value={effectiveTheme}>{children}</FrameContext.Provider>
            </ThemeProvider>
          </MantineProvider>
        </StyleSheetManager>
      )}
    </main>
  );
}

function AppGraph({ isWidget, puck }) {
  return (
    <Box ref={puck?.dragRef} h="100%" aria-label="App graph view">
      <GraphView isWidget={isWidget} />
    </Box>
  );
}

function LibraryGraph({ layoutDirection, trackpadZoom, showGrid, showControls, centerOnLayout, theme, json, puck }) {
  const inheritedTheme = useContext(FrameContext);
  return (
    <Box ref={puck?.dragRef} h="100%" aria-label="Reusable JSON Crack graph">
      <JSONCrack json={json} layoutDirection={layoutDirection} trackpadZoom={trackpadZoom}
        showGrid={showGrid} showControls={showControls} centerOnLayout={centerOnLayout}
        theme={theme === "inherit" ? inheritedTheme : theme} />
    </Box>
  );
}

const directions = ["RIGHT", "DOWN", "LEFT", "UP"].map(value => ({ value, label: value.toLowerCase() }));
const themeChoices = [{ label: "Dark", value: "dark" }, { label: "Light", value: "light" }];
const toggle = label => ({ type: "radio", label, options: [{ label: "On", value: true }, { label: "Off", value: false }] });
const graphFields = {
  layoutDirection: { type: "select", label: "Layout direction", options: directions },
  trackpadZoom: toggle("Zoom on scroll"),
  showGrid: toggle("Show grid"),
};
const graphDefaults = { layoutDirection: "RIGHT", trackpadZoom: false, showGrid: true };
const panelChildren = ["AppGraph", "LibraryGraph", "TreeView", "EditorBar", "ThemeToggle"];

export function createConfig(scenario, styleUrls = []) {
  const initialTheme = scenario.theme ?? "dark";
  return {
    root: {
      render: ({ children }) => <RegionRoot theme={initialTheme} styleUrls={styleUrls}>{children}</RegionRoot>,
    },
    components: {
      Panel: {
        label: "Editor panel",
        inline: true,
        fields: {
          height: { type: "number", label: "Panel height (px)", min: 160, max: 1200 },
          padding: { type: "number", label: "Panel padding (px)", min: 0, max: 72 },
          content: { type: "slot", allow: panelChildren },
        },
        defaultProps: { height: 500, padding: 0, content: [] },
        render: ({ height, padding, content: Content, puck }) => (
          <Box ref={puck?.dragRef} component="section" h={height} p={padding} pos="relative">
            <Content style={{ height: "100%", overflow: "auto" }} />
          </Box>
        ),
      },
      AppGraph: {
        label: "App graph view",
        inline: true,
        permissions: { duplicate: false, delete: false, insert: false },
        fields: { isWidget: toggle("Widget mode") },
        defaultProps: { isWidget: false },
        render: props => <AppGraph {...props} />,
      },
      LibraryGraph: {
        label: "Reusable JSON Crack graph",
        inline: true,
        fields: {
          ...graphFields,
          theme: { type: "select", label: "Canvas theme", options: [{ label: "Follow app", value: "inherit" }, ...themeChoices] },
          showControls: toggle("Built-in controls"),
          centerOnLayout: toggle("Fit after layout"),
          json: { type: "textarea", label: "Graph JSON" },
        },
        defaultProps: { ...graphDefaults, showControls: true, centerOnLayout: true, theme: "inherit", json: exampleText },
        render: props => <LibraryGraph {...props} />,
      },
      TreeView: {
        label: "App JSON tree",
        render: () => <TreeView />,
      },
      EditorBar: {
        label: "App editor bar",
        render: () => <BottomBar />,
      },
      ThemeToggle: {
        label: "App theme toggle",
        render: () => <ThemeToggle />,
      },
    },
  };
}

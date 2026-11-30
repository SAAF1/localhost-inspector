import { useLayoutEffect, useRef } from "react";
import Thumbnail from "./drawdb/src/components/Thumbnail.jsx";
import Table from "./drawdb/src/components/EditorCanvas/Table.jsx";
import SettingsContextProvider, { SettingsContext } from "./drawdb/src/context/SettingsContext.jsx";
import LayoutContextProvider, { LayoutContext } from "./drawdb/src/context/LayoutContext.jsx";
import TransformContextProvider from "./drawdb/src/context/TransformContext.jsx";
import DiagramContextProvider from "./drawdb/src/context/DiagramContext.jsx";
import SelectContextProvider from "./drawdb/src/context/SelectContext.jsx";
import UndoRedoContextProvider from "./drawdb/src/context/UndoRedoContext.jsx";
import { useDiagram, useLayout, useSettings } from "./drawdb/src/hooks/index.js";
import { DB } from "./drawdb/src/data/constants.js";
import { template3 as template } from "./drawdb/src/templates/template3.js";
import { getRelatedFieldKeysByTable, getTableHeight, getTableWidth } from "./drawdb/src/utils/utils.js";
import { ConfigProvider, LocaleProvider } from "./drawdb/node_modules/@douyinfe/semi-ui/lib/es/index.js";
import en_US from "./drawdb/node_modules/@douyinfe/semi-ui/lib/es/locale/source/en_US.js";
import { MemoryRouter } from "./drawdb/node_modules/react-router-dom/dist/index.mjs";
import stylesheet from "./drawdb.css?url";

const relatedFields = getRelatedFieldKeysByTable(template.relationships);
const tableOptions = template.tables.map(({ name }, value) => ({ label: name, value }));
const noop = () => {};

function RegionRoot({ children, theme }) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const document = root.current.ownerDocument;
    const oldTheme = document.body.getAttribute("theme-mode");
    document.body.setAttribute("theme-mode", theme);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = stylesheet;
    document.head.append(link);
    return () => {
      link.remove();
      if (oldTheme === null) document.body.removeAttribute("theme-mode");
      else document.body.setAttribute("theme-mode", oldTheme);
    };
  }, [theme]);

  return (
    <main ref={root} aria-label="DrawDB diagram inspection" className="p-4">
      <MemoryRouter initialEntries={[`/editor?theme=${theme}`]}>
        <LocaleProvider locale={en_US}>
          <ConfigProvider getPopupContainer={() => root.current.ownerDocument.body}>
            <SettingsContextProvider>
              <LayoutContextProvider>
                <TransformContextProvider>
                  <UndoRedoContextProvider>
                    <SelectContextProvider>
                      <DiagramContextProvider>{children}</DiagramContextProvider>
                    </SelectContextProvider>
                  </UndoRedoContextProvider>
                </TransformContextProvider>
              </LayoutContextProvider>
            </SettingsContextProvider>
          </ConfigProvider>
        </LocaleProvider>
      </MemoryRouter>
    </main>
  );
}

function DrawDbSettings({ children, showDataTypes, theme }) {
  const settingsValue = useSettings();
  const layoutValue = useLayout();
  const { setTables, setRelationships } = useDiagram();
  useLayoutEffect(() => {
    setTables(template.tables);
    setRelationships(template.relationships);
  }, [setTables, setRelationships]);
  return (
    <SettingsContext.Provider value={{
      ...settingsValue,
      settings: { ...settingsValue.settings, mode: theme, showDataTypes, showFieldSummary: true, showComments: false },
    }}>
      <LayoutContext.Provider value={{
        ...layoutValue,
        layout: { ...layoutValue.layout, readOnly: true, sidebar: false },
      }}>
        {children}
      </LayoutContext.Provider>
    </SettingsContext.Provider>
  );
}

function CanvasTable({ tableIndex, name, color, collapsed }) {
  const original = template.tables[tableIndex];
  const relatedFieldKeys = relatedFields.get(original.id);
  const tableData = { ...original, x: 12, y: 12, name: name || original.name, color: color || original.color, collapsed };
  const height = getTableHeight(tableData, false, relatedFieldKeys) + 24;
  const width = getTableWidth(tableData) + 24;
  return (
    <svg aria-label={tableData.name + " canvas table"} width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <Table tableData={tableData} isSelected={false} database={DB.GENERIC} relatedFieldKeys={relatedFieldKeys}
        onPointerDown={noop} setHoveredTable={noop} handleGripField={noop} setLinkingLine={noop} />
    </svg>
  );
}

export function createRegistration({ theme }) {
  return {
    syncHostStyles: false,
    config: {
      root: { render: ({ children }) => <RegionRoot theme={theme}>{children}</RegionRoot> },
      components: {
        DrawDbSettings: {
          label: "DrawDB settings",
          fields: {
            showDataTypes: { type: "radio", label: "Show data types", options: [{ label: "On", value: true }, { label: "Off", value: false }] },
            content: { type: "slot", allow: ["TemplateThumbnail", "CanvasTable"] },
          },
          defaultProps: { showDataTypes: true, content: [] },
          render: ({ showDataTypes, content: Content }) => (
            <DrawDbSettings showDataTypes={showDataTypes} theme={theme}>
              <Content className="flex flex-wrap items-start gap-4" />
            </DrawDbSettings>
          ),
        },
        TemplateThumbnail: {
          label: "Template thumbnail",
          inline: true,
          fields: { zoom: { type: "number", min: 0.1, max: 0.5, step: 0.05, label: "Thumbnail zoom" } },
          defaultProps: { zoom: 0.3 },
          render: ({ id, zoom, puck }) => (
            <section ref={puck.dragRef} aria-label={template.title + " thumbnail"} className="w-full">
              <h2>{template.title}</h2>
              <div className="h-48">
                <Thumbnail diagram={template} i={id} zoom={zoom} theme={theme} />
              </div>
            </section>
          ),
        },
        CanvasTable: {
          label: "Canvas table",
          fields: {
            tableIndex: { type: "select", label: "Source table", options: tableOptions },
            name: { type: "text", label: "Table name override" },
            color: { type: "text", label: "Color override (CSS color)" },
            collapsed: { type: "radio", label: "Collapse unlinked columns", options: [{ label: "No", value: false }, { label: "Yes", value: true }] },
          },
          defaultProps: { tableIndex: 0, name: "", color: "", collapsed: false },
          render: props => <CanvasTable {...props} />,
        },
      },
    },
  };
}

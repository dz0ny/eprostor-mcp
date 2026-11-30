// Identiteta strani. Napaja naslove, meta opis in JSON-LD (Organization / WebSite / SoftwareApplication).
export const SITE_NAME = "eprostor MCP";
export const SITE_DESCRIPTION =
	"MCP strežnik za Claude nad javnimi prostorskimi podatki Slovenije: kataster GURS, državne ceste DRSI s stacionažo in PLDP, ARSO Atlas okolja, vodovarstvena območja in slike karte z vgrajenimi viri.";

export const BUNDLE_PATH = "/eprostor.mcpb";
export const BUNDLE_VERSION = "0.1.0"; // iz ../manifest.json
export const TOOL_COUNT = 28; // število orodij v ../manifest.json

// Kontakt za Organization schema. Brez potrjenih podatkov raje null kot napačno.
export const SITE_CONTACT: {
	email: string | null;
	telephone: string | null;
	contactType: string;
	address: {
		streetAddress: string;
		addressLocality: string;
		postalCode: string;
		addressCountry: string;
	} | null;
	sameAs: string[];
} = {
	email: null,
	telephone: null,
	contactType: "customer support",
	address: null,
	sameAs: [],
};

// Test-only entry point (`@console/shared/ui/testing`): never import it from production code.
export { blend, contrast, luminance } from './contrast';
export {
  openSelect,
  pickSelectOption,
  selectLabelOf,
  selectOptionsOf,
  selectValueOf,
  type SelectOptionView,
} from './select-harness';

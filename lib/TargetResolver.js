import TermSet from '@rdfjs/term-set'
import * as ns from './namespaces.js'
import resolveClasses from './resolveClasses.js'
import { select } from './sparql.js'

class TargetResolver {
  constructor (shapeOrPtr) {
    // Accept either the 'shape' object (experimental) or a ptr (legacy/vendored)
    const ptr = shapeOrPtr && shapeOrPtr.ptr ? shapeOrPtr.ptr : shapeOrPtr

    this.targetClass = new TermSet([
      ...resolveClasses(ptr.hasOut([ns.rdf.type], [ns.sh.NodeShape])),
      ...resolveClasses(ptr.out([ns.sh.targetClass]))
    ])

    // Support either compiled node-expression functions (experimental) or legacy targetNode terms
    if (shapeOrPtr && shapeOrPtr.validator) {
      this.targetNodeFuncs = shapeOrPtr.validator.functionRegistry.compileAll(ptr.out([ns.sh.targetNode]))
    } else {
      this.targetNode = ptr.out([ns.sh.targetNode]).terms
    }

    this.targetObjectsOf = ptr.out([ns.sh.targetObjectsOf]).terms
    this.targetSubjectsOf = ptr.out([ns.sh.targetSubjectsOf]).terms

    // Legacy SHACL-AF: detect sh:target blank nodes that include a sh:select (SPARQLTarget)
    this.sparqlTargets = []
    for (const targetPtr of ptr.out([ns.sh.target])) {
      const selectQuery = targetPtr.out([ns.sh.select]).value
      if (selectQuery) this.sparqlTargets.push({ query: selectQuery, targetPtr })
    }
  }

  async resolve (context) {
    const any = context.focusNode.node([null])

    // Collect ptrs from multiple target mechanisms
    const ptrs = []

    // targetClass matches
    ptrs.push(...context.focusNode.hasOut([ns.rdf.type], this.targetClass).ptrs)

    // node-expression compiled functions (experimental)
    if (this.targetNodeFuncs) {
      for (const fn of this.targetNodeFuncs) ptrs.push(...(await fn(context)).ptrs)
    }

    // legacy targetNode terms (vendored/fork behavior)
    if (this.targetNode) ptrs.push(...context.focusNode.node(this.targetNode).ptrs)

    // basic object/subject traversal targets
    ptrs.push(...any.execute({ start: 'object', end: 'object', predicates: this.targetObjectsOf }).ptrs)
    ptrs.push(...any.execute({ start: 'subject', end: 'subject', predicates: this.targetSubjectsOf }).ptrs)

    // SPARQL targets (sh:select) — run and merge results
    for (const sparqlTarget of this.sparqlTargets) {
      try {
        const sparqlPtrs = await this.executeSparqlTarget(sparqlTarget, context)
        ptrs.push(...sparqlPtrs)
      } catch (err) {
        // preserve behaviour: log and continue
        console.error('Error executing SPARQL target:', err.message)
      }
    }

    const resolved = context.focusNode.clone({ ptrs })
    return resolved.node([...new TermSet(resolved.terms)])
  }

  async executeSparqlTarget (sparqlTarget, context) {
    const { query } = sparqlTarget

    try {
      // Execute SPARQL SELECT query with empty bindings
      const bindingsArray = await select({
        dataset: context.focusNode.dataset,
        factory: context.factory,
        query,
        bindings: []
      })

      // Extract the ?this variable and convert to ptrs
      const terms = []
      const thisVar = context.factory.variable('this')
      for (const binding of bindingsArray) {
        const thisTerm = binding.get(thisVar)
        if (thisTerm) terms.push(thisTerm)
      }

      return context.focusNode.node(terms).ptrs
    } catch (error) {
      throw new Error(`SPARQL target query failed: ${error.message}`)
    }
  }
}

export default TargetResolver
